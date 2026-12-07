// The two ways a user places the Image next to a ComfyUI container (see
// GLOSSARY.md, Topologies), started from the image under test. ComfyUI itself
// is absent on purpose: comfy-mcp connects to it lazily, so both topologies
// run to a working MCP server without it.
import { randomBytes } from 'node:crypto'

import { docker, runDocker } from './docker.ts'

export type Topology = 'shared-network' | 'named-service'

export interface ProbeTarget {
  // Base URL of the MCP proxy as seen from where an MCP client sits.
  baseUrl: string
  // Host of that base URL: the only host a probe accepts.
  host: string
  // `docker run` arguments that place a container where an MCP client sits.
  clientNetworkArguments: string[]
}

export interface RunningServer extends ProbeTarget {
  topology: Topology
  containerName: string
  // Standard error of the server container, for failure messages.
  logs: () => Promise<string>
  stop: () => Promise<void>
}

export interface StartServerOptions {
  image: string
  topology: Topology
  // Replaces the image's CMD wholesale, exactly like a Compose `command:`.
  // Unset keeps the image's default command.
  arguments?: readonly string[]
  environment?: Record<string, string>
}

// One access token per call, never a literal: it exists only in this process
// and in the environment of the containers it starts.
export const generateAccessToken = (): string => randomBytes(32).toString('hex')

// The port the image's default command listens on.
const defaultPort = 8000

const portArgumentPrefix = '--port='

const runIdentifier = `comfy-mcp-proxy-test-${process.pid}-${randomBytes(4).toString('hex')}`

const environmentArguments = (environment: Record<string, string> | undefined): string[] =>
  Object.entries(environment ?? {}).flatMap(([name, value]) => ['--env', `${name}=${value}`])

// The port the server listens on: `--port=N` in its arguments, else the image
// default.
const resolvePort = (arguments_: readonly string[] | undefined): number => {
  const portArgument = arguments_?.find((argument) => argument.startsWith(portArgumentPrefix))
  return portArgument === undefined ? defaultPort : Number(portArgument.slice(portArgumentPrefix.length))
}

const startServerContainer = async (
  containerName: string,
  networkArguments: string[],
  options: StartServerOptions,
): Promise<void> => {
  await docker(
    'run',
    '--detach',
    '--rm',
    '--name',
    containerName,
    '--init',
    ...networkArguments,
    ...environmentArguments(options.environment),
    options.image,
    ...(options.arguments ?? []),
  )
}

const removeContainers = async (containerNames: string[]): Promise<void> => {
  await runDocker(['rm', '--force', ...containerNames])
}

const removeNetwork = async (networkName: string): Promise<void> => {
  await runDocker(['network', 'rm', networkName])
}

const readServerLogs = (containerName: string) => async (): Promise<string> =>
  (await runDocker(['logs', containerName])).stderr.trim()

// The proxy shares the network namespace of a ComfyUI container, so ComfyUI
// sits on its loopback. A sleeping container stands in for ComfyUI: it owns
// the namespace and nothing else.
const startSharedNetwork = async (options: StartServerOptions): Promise<RunningServer> => {
  const networkName = `${runIdentifier}-shared`
  const namespaceOwner = `${runIdentifier}-shared-comfyui`
  const containerName = `${runIdentifier}-shared-comfy-mcp`
  await docker('network', 'create', '--internal', networkName)
  try {
    await docker(
      'run',
      '--detach',
      '--rm',
      '--name',
      namespaceOwner,
      '--network',
      networkName,
      '--entrypoint',
      'sleep',
      options.image,
      'infinity',
    )
    await startServerContainer(containerName, ['--network', `container:${namespaceOwner}`], options)
  } catch (error) {
    await removeContainers([containerName, namespaceOwner])
    await removeNetwork(networkName)
    throw error
  }
  return {
    topology: 'shared-network',
    baseUrl: `http://127.0.0.1:${resolvePort(options.arguments)}`,
    host: '127.0.0.1',
    clientNetworkArguments: ['--network', `container:${namespaceOwner}`],
    containerName,
    logs: readServerLogs(containerName),
    stop: async () => {
      await removeContainers([containerName, namespaceOwner])
      await removeNetwork(networkName)
    },
  }
}

// The proxy and ComfyUI are separate services on one network. The proxy is
// reachable as `comfy-mcp`, and only once its arguments allow that host.
const startNamedService = async (options: StartServerOptions): Promise<RunningServer> => {
  const networkName = `${runIdentifier}-named`
  const containerName = `${runIdentifier}-named-comfy-mcp`
  await docker('network', 'create', '--internal', networkName)
  try {
    await startServerContainer(containerName, ['--network', networkName, '--network-alias', 'comfy-mcp'], options)
  } catch (error) {
    await removeContainers([containerName])
    await removeNetwork(networkName)
    throw error
  }
  return {
    topology: 'named-service',
    baseUrl: `http://comfy-mcp:${resolvePort(options.arguments)}`,
    host: 'comfy-mcp',
    clientNetworkArguments: ['--network', networkName],
    containerName,
    logs: readServerLogs(containerName),
    stop: async () => {
      await removeContainers([containerName])
      await removeNetwork(networkName)
    },
  }
}

export const startServer = async (options: StartServerOptions): Promise<RunningServer> =>
  options.topology === 'shared-network' ? startSharedNetwork(options) : startNamedService(options)
