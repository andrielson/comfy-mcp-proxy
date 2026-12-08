// Docker Compose lifecycle driver for the Tests stack. Every invocation uses
// argument vectors with explicit `--file` and `--project-name`, so an exported
// COMPOSE_PROJECT_NAME can never hijack the stack, and container names and
// image tags are resolved at run time rather than derived from conventions.
import { execFileSync } from 'node:child_process'
import { basename } from 'node:path'

import { resolveComposeProject } from './compose-project.ts'
import {
  type BinaryCommandResult,
  type CommandResult,
  runDocker as defaultRunDocker,
  runDockerBytes as defaultRunDockerBytes,
  isDockerAvailable,
} from './docker.ts'
import { testsComposePath, testsEnvPath } from './repository.ts'
import type { ProbeTarget } from './topologies.ts'

export type DockerRunner = (
  arguments_: readonly string[],
  environment?: Record<string, string>,
) => Promise<CommandResult>

export type DockerBytesRunner = (
  arguments_: readonly string[],
  environment?: Record<string, string>,
) => Promise<BinaryCommandResult>

export interface StartTestsStackOptions {
  environment?: Record<string, string>
  composeFile?: string
  envPath?: string
  runDocker?: DockerRunner
  runDockerBytes?: DockerBytesRunner
}

export interface VolumeReader {
  // Reads exact bytes of a file inside the Compose volume through a read-only one-off container.
  readFile: (relativePath: string) => Promise<Uint8Array>
  // Lists all paths recursively under a directory inside the Compose volume through a read-only one-off container.
  listEntries: (relativePath: string) => Promise<string[]>
}

export interface RunningTestsStack {
  project: string
  composeFile: string
  // Resolves a service's live container name via `compose ps --quiet` + `docker inspect`.
  serviceContainer: (service: string) => Promise<string>
  // Resolves the project-scoped image name built for a service via `docker inspect`.
  serviceImage: (service: string) => Promise<string>
  // Resolves the project-scoped Docker volume name via `docker volume ls` labels.
  volumeName: (volume: string) => Promise<string>
  // Resolves the project-scoped Docker network name via `docker network ls` labels.
  networkName: (network: string) => Promise<string>
  // Opens a read-only handle over one Compose volume, using `readerImage` for one-off reads.
  volumeReader: (volume: string, readerImage: string) => VolumeReader
  // Copies a client-side file into a service's container under a directory,
  // creating the directory first. `docker cp` travels through the CLI, so it
  // works against any daemon host; returns the container path the file landed
  // at (`<directory>/<basename>`).
  copyIntoService: (service: string, localPath: string, containerDirectory: string) => Promise<string>
  // Captures logs for one service (or the whole stack when omitted), for failure diagnostics.
  serviceLogs: (service?: string) => Promise<string>
  // Builds a ProbeTarget inside the ComfyUI service's network namespace.
  sharedNetworkTarget: (comfyuiService?: string, port?: number) => Promise<ProbeTarget>
  // Builds a ProbeTarget on a Compose network targeting an Image service by its network alias.
  namedServiceTarget: (host: string, network?: string, port?: number) => Promise<ProbeTarget>
  // Tears down containers, volumes and networks of the Tests stack.
  stop: () => Promise<void>
}

let composeAvailable: boolean | undefined

// Checks both the Docker daemon and the Compose CLI plugin once per process.
export const isComposeAvailable = (): boolean => {
  if (composeAvailable === undefined) {
    if (!isDockerAvailable()) {
      composeAvailable = false
    } else {
      try {
        execFileSync('docker', ['compose', 'version'], { timeout: 10_000, stdio: 'ignore' })
        composeAvailable = true
      } catch {
        composeAvailable = false
      }
    }
  }
  return composeAvailable
}

const formatCommandFailure = (arguments_: readonly string[], result: { exitCode: number; stderr: string }): string =>
  `docker ${arguments_.join(' ')} exited with code ${result.exitCode}\n${result.stderr.trim()}`

const combineOutput = (result: CommandResult): string =>
  [result.stdout.trim(), result.stderr.trim()].filter((part) => part.length > 0).join('\n')

export const startTestsStack = async (options: StartTestsStackOptions = {}): Promise<RunningTestsStack> => {
  const composeFile = options.composeFile ?? testsComposePath
  const envPath = options.envPath ?? testsEnvPath
  const runDocker = options.runDocker ?? defaultRunDocker
  const runDockerBytes = options.runDockerBytes ?? defaultRunDockerBytes
  const environment = options.environment
  const project = await resolveComposeProject(envPath)
  const baseArguments = ['compose', '--file', composeFile, '--project-name', project]

  const runCompose = (arguments_: readonly string[]): Promise<CommandResult> =>
    runDocker([...baseArguments, ...arguments_], environment)

  const compose = async (arguments_: readonly string[]): Promise<string> => {
    const fullArguments = [...baseArguments, ...arguments_]
    const result = await runDocker(fullArguments, environment)
    if (result.exitCode !== 0) {
      throw new Error(formatCommandFailure(fullArguments, result))
    }
    return result.stdout
  }

  const docker = async (arguments_: readonly string[]): Promise<string> => {
    const result = await runDocker(arguments_)
    if (result.exitCode !== 0) {
      throw new Error(formatCommandFailure(arguments_, result))
    }
    return result.stdout
  }

  const resolveContainerId = async (service: string): Promise<string> => {
    const output = await compose(['ps', '--quiet', service])
    const containerId = output
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    if (containerId === undefined) {
      throw new Error(`compose service ${service} has no running container in project ${project}`)
    }
    return containerId
  }

  const serviceContainer = async (service: string): Promise<string> => {
    const containerId = await resolveContainerId(service)
    const rawName = (await docker(['inspect', '--format', '{{.Name}}', containerId])).trim()
    return rawName.replace(/^\//, '')
  }

  const serviceImage = async (service: string): Promise<string> => {
    const containerId = await resolveContainerId(service)
    return (await docker(['inspect', '--format', '{{.Config.Image}}', containerId])).trim()
  }

  const volumeName = async (volume: string): Promise<string> => {
    const output = await docker([
      'volume',
      'ls',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--filter',
      `label=com.docker.compose.volume=${volume}`,
      '--format',
      '{{.Name}}',
    ])
    const resolved = output
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    if (resolved === undefined) {
      throw new Error(`compose volume ${volume} not found in project ${project}`)
    }
    return resolved
  }

  const networkName = async (network: string): Promise<string> => {
    const output = await docker([
      'network',
      'ls',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--filter',
      `label=com.docker.compose.network=${network}`,
      '--format',
      '{{.Name}}',
    ])
    const resolved = output
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.length > 0)
    if (resolved === undefined) {
      throw new Error(`compose network ${network} not found in project ${project}`)
    }
    return resolved
  }

  const volumeReader = (volume: string, readerImage: string): VolumeReader => {
    const mountArguments = async (): Promise<string[]> => {
      const resolvedVolume = await volumeName(volume)
      return ['run', '--rm', '--mount', `type=volume,source=${resolvedVolume},target=/volume,readonly`]
    }

    return {
      readFile: async (relativePath: string): Promise<Uint8Array> => {
        const normalizedPath = relativePath.replace(/^\/+/, '')
        const arguments_ = [
          ...(await mountArguments()),
          '--entrypoint',
          'cat',
          readerImage,
          `/volume/${normalizedPath}`,
        ]
        const result = await runDockerBytes(arguments_)
        if (result.exitCode !== 0) {
          throw new Error(formatCommandFailure(arguments_, result))
        }
        return result.stdout
      },
      listEntries: async (relativePath: string): Promise<string[]> => {
        const normalizedPath = relativePath.replace(/^\/+/, '').replace(/\/+$/, '')
        const targetPath = normalizedPath.length > 0 ? `/volume/${normalizedPath}` : '/volume'
        const output = await docker([...(await mountArguments()), '--entrypoint', 'find', readerImage, targetPath])
        return output
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .map((line) => line.replace(/^\/volume\/?/, ''))
          .sort()
      },
    }
  }

  const serviceLogs = async (service?: string): Promise<string> => {
    const arguments_ = service === undefined ? ['logs', '--no-color'] : ['logs', '--no-color', service]
    return combineOutput(await runCompose(arguments_))
  }

  const copyIntoService = async (service: string, localPath: string, containerDirectory: string): Promise<string> => {
    const container = await serviceContainer(service)
    const mkdirArguments = ['exec', container, 'mkdir', '--parents', containerDirectory]
    const created = await runDocker(mkdirArguments)
    if (created.exitCode !== 0) {
      throw new Error(formatCommandFailure(mkdirArguments, created))
    }
    const target = `${containerDirectory}/${basename(localPath)}`
    const copyArguments = ['cp', localPath, `${container}:${target}`]
    const copied = await runDocker(copyArguments)
    if (copied.exitCode !== 0) {
      throw new Error(formatCommandFailure(copyArguments, copied))
    }
    return target
  }

  const stop = async (): Promise<void> => {
    await runCompose(['down', '--volumes', '--remove-orphans'])
  }

  // Defensive teardown before bring-up clears anything a killed prior run left
  // behind in this worktree's project.
  await stop()

  try {
    await compose(['build'])
    await compose(['up', '--detach', '--wait'])
  } catch (error) {
    const logs = await serviceLogs()
    await stop()
    const detail = logs.length > 0 ? `\nstack logs:\n${logs}` : ''
    throw new Error(`Tests stack bring-up failed for project ${project}${detail}`, { cause: error })
  }

  return {
    project,
    composeFile,
    serviceContainer,
    serviceImage,
    volumeName,
    networkName,
    volumeReader,
    copyIntoService,
    serviceLogs,
    sharedNetworkTarget: async (comfyuiService = 'comfyui', port = 8000): Promise<ProbeTarget> => {
      const containerName = await serviceContainer(comfyuiService)
      return {
        baseUrl: `http://127.0.0.1:${port}`,
        host: '127.0.0.1',
        clientNetworkArguments: ['--network', `container:${containerName}`],
      }
    },
    namedServiceTarget: async (host: string, network = 'tests', port = 8000): Promise<ProbeTarget> => {
      const resolvedNetwork = await networkName(network)
      return {
        baseUrl: `http://${host}:${port}`,
        host,
        clientNetworkArguments: ['--network', resolvedNetwork],
      }
    },
    stop,
  }
}
