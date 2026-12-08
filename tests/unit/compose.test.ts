// Unit suite for the Tests stack Compose lifecycle driver, tested at the
// Docker CLI argument-vector seam without talking to a real daemon.
import { afterEach, describe, expect, test } from 'bun:test'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type DockerRunner, startTestsStack } from '../helpers/compose.ts'
import type { CommandResult } from '../helpers/docker.ts'
import { generateAccessToken } from '../helpers/topologies.ts'

const temporaryDirectories: string[] = []

const createTemporaryEnvPath = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'comfy-mcp-proxy-compose-'))
  temporaryDirectories.push(directory)
  return join(directory, '.env')
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

interface RecordedCall {
  arguments: readonly string[]
  environment: Record<string, string> | undefined
}

const ok = (stdout = '', stderr = ''): CommandResult => ({ exitCode: 0, stdout, stderr })

describe('startTestsStack', () => {
  test('runs defensive down, build, up --detach --wait, and teardown with explicit --file and --project-name', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const accessToken = generateAccessToken()
    const calls: RecordedCall[] = []
    const runner: DockerRunner = async (arguments_, environment) => {
      calls.push({ arguments: arguments_, environment })
      return ok()
    }

    const stack = await startTestsStack({
      composeFile,
      envPath,
      environment: { MCP_PROXY_AUTH_TOKEN_SHARED: accessToken },
      runDocker: runner,
    })

    const prefix = ['compose', '--file', composeFile, '--project-name', stack.project]
    expect(calls.map((call) => call.arguments)).toEqual([
      [...prefix, 'down', '--volumes', '--remove-orphans'],
      [...prefix, 'build'],
      [...prefix, 'up', '--detach', '--wait'],
    ])
    expect(calls[2]?.environment).toEqual({ MCP_PROXY_AUTH_TOKEN_SHARED: accessToken })

    await stack.stop()
    expect(calls[3]?.arguments).toEqual([...prefix, 'down', '--volumes', '--remove-orphans'])
  })

  test('resolves container names, images, and Shared-network target at run time via compose ps --quiet and docker inspect', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const runner: DockerRunner = async (arguments_) => {
      if (arguments_.includes('ps') && arguments_.includes('comfyui')) {
        return ok('abc123def456\n')
      }
      if (arguments_.includes('ps') && arguments_.includes('comfy-mcp-shared')) {
        return ok('999888777666\n')
      }
      if (arguments_[0] === 'inspect' && arguments_.includes('{{.Name}}') && arguments_.includes('abc123def456')) {
        return ok('/comfy-mcp-proxy-tests-12345678-comfyui-1\n')
      }
      if (
        arguments_[0] === 'inspect' &&
        arguments_.includes('{{.Config.Image}}') &&
        arguments_.includes('999888777666')
      ) {
        return ok('comfy-mcp-proxy-tests-12345678-comfy-mcp-shared:latest\n')
      }
      return ok()
    }

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    expect(await stack.serviceContainer('comfyui')).toBe('comfy-mcp-proxy-tests-12345678-comfyui-1')
    expect(await stack.serviceImage('comfy-mcp-shared')).toBe('comfy-mcp-proxy-tests-12345678-comfy-mcp-shared:latest')
    expect(await stack.sharedNetworkTarget()).toEqual({
      baseUrl: 'http://127.0.0.1:8000',
      host: '127.0.0.1',
      clientNetworkArguments: ['--network', 'container:comfy-mcp-proxy-tests-12345678-comfyui-1'],
    })
  })

  test('captures logs and tears down volumes and orphans when bring-up fails', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const calls: string[][] = []
    const runner: DockerRunner = async (arguments_) => {
      calls.push([...arguments_])
      if (arguments_.includes('up')) {
        return { exitCode: 1, stdout: '', stderr: 'dependency failed to start: container comfyui is unhealthy' }
      }
      if (arguments_.includes('logs')) {
        return ok('comfyui-1 | startup error detail\n')
      }
      return ok()
    }

    await expect(startTestsStack({ composeFile, envPath, runDocker: runner })).rejects.toThrow(/startup error detail/)
    const lastCall = calls.at(-1)
    expect(lastCall?.slice(-3)).toEqual(['down', '--volumes', '--remove-orphans'])
  })

  test('copies a client-side file into a service container with mkdir --parents followed by docker cp', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const calls: string[][] = []
    const runner: DockerRunner = async (arguments_) => {
      calls.push([...arguments_])
      if (arguments_.includes('ps') && arguments_.includes('comfy-mcp-shared')) {
        return ok('abc123def456\n')
      }
      if (arguments_[0] === 'inspect' && arguments_.includes('{{.Name}}') && arguments_.includes('abc123def456')) {
        return ok('/comfy-mcp-proxy-tests-12345678-comfy-mcp-shared-1\n')
      }
      return ok()
    }

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    const target = await stack.copyIntoService(
      'comfy-mcp-shared',
      '/repo/tests/workflows/no-model.json',
      '/tmp/comfy-mcp-proxy-tests/workflows',
    )
    expect(target).toBe('/tmp/comfy-mcp-proxy-tests/workflows/no-model.json')
    expect(calls.slice(-2)).toEqual([
      [
        'exec',
        'comfy-mcp-proxy-tests-12345678-comfy-mcp-shared-1',
        'mkdir',
        '--parents',
        '/tmp/comfy-mcp-proxy-tests/workflows',
      ],
      [
        'cp',
        '/repo/tests/workflows/no-model.json',
        'comfy-mcp-proxy-tests-12345678-comfy-mcp-shared-1:/tmp/comfy-mcp-proxy-tests/workflows/no-model.json',
      ],
    ])
  })

  test('copyIntoService reports the failing docker command with its stderr', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const runner: DockerRunner = async (arguments_) => {
      if (arguments_.includes('ps') && arguments_.includes('comfy-mcp-shared')) {
        return ok('abc123def456\n')
      }
      if (arguments_[0] === 'inspect' && arguments_.includes('{{.Name}}') && arguments_.includes('abc123def456')) {
        return ok('/comfy-mcp-proxy-tests-12345678-comfy-mcp-shared-1\n')
      }
      if (arguments_[0] === 'exec') {
        return { exitCode: 1, stdout: '', stderr: 'container is not running' }
      }
      return ok()
    }

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    await expect(
      stack.copyIntoService('comfy-mcp-shared', '/repo/tests/workflows/taesd.json', '/tmp/workflows'),
    ).rejects.toThrow(/container is not running/)
  })

  test('resolves a Compose volume by project and volume labels and reads a file read-only via a one-off container', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const calls: string[][] = []
    const expectedBytes = new Uint8Array([0x00, 0x01, 0x02, 0xff])
    const runner: DockerRunner = async (arguments_) => {
      calls.push([...arguments_])
      if (arguments_[0] === 'volume' && arguments_[1] === 'ls') {
        return ok('comfy-mcp-proxy-tests-12345678_comfyui-basedir\n')
      }
      return ok()
    }
    const bytesRunner = async (
      arguments_: readonly string[],
    ): Promise<{ exitCode: number; stdout: Uint8Array; stderr: string }> => {
      calls.push([...arguments_])
      return { exitCode: 0, stdout: expectedBytes, stderr: '' }
    }

    const stack = await startTestsStack({
      composeFile,
      envPath,
      runDocker: runner,
      runDockerBytes: bytesRunner,
    })

    const resolvedVolume = await stack.volumeName('comfyui-basedir')
    expect(resolvedVolume).toBe('comfy-mcp-proxy-tests-12345678_comfyui-basedir')
    expect(calls.at(-1)).toEqual([
      'volume',
      'ls',
      '--filter',
      `label=com.docker.compose.project=${stack.project}`,
      '--filter',
      'label=com.docker.compose.volume=comfyui-basedir',
      '--format',
      '{{.Name}}',
    ])

    const reader = stack.volumeReader('comfyui-basedir', 'reader:image')
    const bytes = await reader.readFile('models/vae/shared-dummy.safetensors')
    expect(bytes).toEqual(expectedBytes)
    expect(calls.at(-1)).toEqual([
      'run',
      '--rm',
      '--mount',
      'type=volume,source=comfy-mcp-proxy-tests-12345678_comfyui-basedir,target=/volume,readonly',
      '--entrypoint',
      'cat',
      'reader:image',
      '/volume/models/vae/shared-dummy.safetensors',
    ])
  })

  test('resolves a Compose network by project and network labels and builds a Named-service ProbeTarget', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const calls: string[][] = []
    const runner: DockerRunner = async (arguments_) => {
      calls.push([...arguments_])
      if (arguments_[0] === 'network' && arguments_[1] === 'ls') {
        return ok('comfy-mcp-proxy-tests-12345678_tests\n')
      }
      return ok()
    }

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    const resolvedNetwork = await stack.networkName('tests')
    expect(resolvedNetwork).toBe('comfy-mcp-proxy-tests-12345678_tests')
    expect(calls.at(-1)).toEqual([
      'network',
      'ls',
      '--filter',
      `label=com.docker.compose.project=${stack.project}`,
      '--filter',
      'label=com.docker.compose.network=tests',
      '--format',
      '{{.Name}}',
    ])

    expect(await stack.namedServiceTarget('comfy-mcp')).toEqual({
      baseUrl: 'http://comfy-mcp:8000',
      host: 'comfy-mcp',
      clientNetworkArguments: ['--network', 'comfy-mcp-proxy-tests-12345678_tests'],
    })

    expect(await stack.namedServiceTarget('comfy-mcp-shared-models', 'tests', 9000)).toEqual({
      baseUrl: 'http://comfy-mcp-shared-models:9000',
      host: 'comfy-mcp-shared-models',
      clientNetworkArguments: ['--network', 'comfy-mcp-proxy-tests-12345678_tests'],
    })
  })

  test('networkName fails clearly when the Compose network does not exist in the project', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const runner: DockerRunner = async () => ok('')

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    await expect(stack.networkName('missing')).rejects.toThrow(/compose network missing not found/)
  })

  test('lists entries under a Compose volume path read-only via find, stripped and sorted', async () => {
    const envPath = createTemporaryEnvPath()
    const composeFile = '/fake/tests/compose.yaml'
    const calls: string[][] = []
    const runner: DockerRunner = async (arguments_) => {
      calls.push([...arguments_])
      if (arguments_[0] === 'volume' && arguments_[1] === 'ls') {
        return ok('comfy-mcp-proxy-tests-12345678_comfyui-basedir\n')
      }
      if (arguments_[0] === 'run' && arguments_.includes('find')) {
        return ok('/volume/models/vae/shared-dummy.safetensors\n/volume/models\n/volume/models/vae\n')
      }
      return ok()
    }

    const stack = await startTestsStack({ composeFile, envPath, runDocker: runner })

    const reader = stack.volumeReader('comfyui-basedir', 'reader:image')
    const entries = await reader.listEntries('models')
    expect(entries).toEqual(['models', 'models/vae', 'models/vae/shared-dummy.safetensors'])
    expect(calls.at(-1)).toEqual([
      'run',
      '--rm',
      '--mount',
      'type=volume,source=comfy-mcp-proxy-tests-12345678_comfyui-basedir,target=/volume,readonly',
      '--entrypoint',
      'find',
      'reader:image',
      '/volume/models',
    ])
  })
})
