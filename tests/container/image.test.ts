// Container suite: the Image's contract, run against the image built from
// src/Dockerfile. Every expected value comes from the Dockerfile itself: the
// suite never writes a version a second time. ComfyUI is absent throughout —
// comfy-mcp connects to it lazily, so the CLI tools, the HTTP surface and a
// real MCP session are all verifiable without it.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { buildTestImage, docker, isDockerAvailable } from '../helpers/docker.ts'
import {
  type NameValuePair,
  type PinLabel,
  parseEnvironmentDefaults,
  parsePinLabels,
  parseVersionPins,
  readDockerfile,
  type VersionPin,
} from '../helpers/dockerfile.ts'
import { type ProbeResponse, probe } from '../helpers/http-probe.ts'
import { valuesUnderKey } from '../helpers/json.ts'
import { authorizationHeader, callTool, type McpSession, openMcpSession } from '../helpers/mcp-client.ts'
import { pollUntil } from '../helpers/poll-until.ts'
import { generateAccessToken, type ProbeTarget, type RunningServer, startServer } from '../helpers/topologies.ts'

// Docker is optional on a developer machine: without it the suite skips, with
// a visible notice. In CI the same situation is a failure — a wedged daemon
// must not leave the required check green with everything skipped.
const dockerAvailable = isDockerAvailable()
if (!dockerAvailable) {
  if (process.env.CI !== undefined) {
    throw new Error('docker: unavailable in CI, where the container suite must run')
  }
  console.warn('docker: unavailable — the container suite will skip')
}

// A Docker operation takes seconds: bun:test's default budget per test would
// cut the longer ones short.
const testTimeoutMs = 60_000
// A cold build pulls the base image and fills three tool environments.
const buildTimeoutMs = 20 * 60_000
// The server needs a moment to start its Python processes.
const readinessTimeoutMs = 60_000
const requestTimeoutMs = 10_000

const containerTest = (name: string, body: () => void | Promise<unknown>): void => test(name, body, testTimeoutMs)

const pin = (pins: ReadonlyMap<string, VersionPin>, name: string): string => {
  const value = pins.get(name)?.value
  if (value === undefined) {
    throw new Error(`the Dockerfile declares no valued ARG ${name}`)
  }
  return value
}

const health = (server: ProbeTarget, image: string, headers: Record<string, string> = {}): Promise<ProbeResponse> =>
  probe(server, image, {
    method: 'GET',
    url: `${server.baseUrl}/healthz`,
    headers,
    timeoutMs: requestTimeoutMs,
  })

const expectHealth = async (server: ProbeTarget, image: string, accessToken: string): Promise<void> => {
  expect((await health(server, image)).status).toBe(401)
  const accepted = await health(server, image, authorizationHeader(accessToken))
  expect(accepted.status).toBe(204)
  expect(accepted.body).toBe('')
}

// Polls /healthz until it answers 204. A server that never gets there is
// reported with its logs: a container that exits at startup is otherwise an
// opaque connection error.
const waitUntilHealthy = async (server: RunningServer, image: string, accessToken: string): Promise<void> => {
  try {
    await pollUntil(
      async () => ((await health(server, image, authorizationHeader(accessToken))).status === 204 ? true : undefined),
      { timeoutMs: readinessTimeoutMs },
    )
  } catch (error) {
    throw new Error(
      `the server did not answer /healthz with 204 within ${readinessTimeoutMs} ms
server logs:
${await server.logs()}`,
      { cause: error },
    )
  }
}

// Runs inside the server container, with the image's own Python: for every
// process whose command line names `program`, whether that process sees the
// environment variable `variable`.
const processSeesEnvironmentSource = `
import glob, json, sys
program, variable = sys.argv[1], sys.argv[2]
seen = []
for path in glob.glob("/proc/[0-9]*/cmdline"):
    try:
        with open(path, "rb") as stream:
            words = stream.read().split(b"\\0")
        with open(path.replace("cmdline", "environ"), "rb") as stream:
            entries = stream.read().split(b"\\0")
    except OSError:
        continue
    if any(program.encode() in word for word in words):
        names = [entry.split(b"=", 1)[0].decode("utf-8", "replace") for entry in entries]
        seen.append(variable in names)
print(json.dumps(seen))
`

const processesSeeingEnvironment = async (
  server: RunningServer,
  program: string,
  variable: string,
): Promise<boolean[]> => {
  const output = await docker(
    'exec',
    server.containerName,
    'python3',
    '-c',
    processSeesEnvironmentSource,
    program,
    variable,
  )
  return JSON.parse(output) as boolean[]
}

interface ImageConfiguration {
  Entrypoint: string[] | null
  Cmd: string[] | null
  Env: string[]
  Labels: Record<string, string>
}

describe.skipIf(!dockerAvailable)('Container suite', () => {
  let image = ''
  let pins: ReadonlyMap<string, VersionPin> = new Map()
  let pinLabels: PinLabel[] = []
  let environmentDefaults: NameValuePair[] = []
  let configuration: ImageConfiguration = {
    Entrypoint: null,
    Cmd: null,
    Env: [],
    Labels: {},
  }

  beforeAll(async () => {
    const dockerfile = await readDockerfile()
    pins = new Map(parseVersionPins(dockerfile).map((each) => [each.name, each]))
    pinLabels = parsePinLabels(dockerfile)
    environmentDefaults = parseEnvironmentDefaults(dockerfile)
    image = await buildTestImage()
    const inspected: unknown = JSON.parse(await docker('image', 'inspect', image))
    if (!Array.isArray(inspected)) {
      throw new Error('docker image inspect printed no list')
    }
    configuration = (inspected[0] as { Config: ImageConfiguration }).Config
  }, buildTimeoutMs)

  // One command in a throwaway container, with no network at all.
  const runWithDefaultEntrypoint = (...arguments_: string[]): Promise<string> =>
    docker('run', '--rm', '--network', 'none', image, ...arguments_)

  // Same, behind another entrypoint than the image's own.
  const runWithEntrypoint = (entrypoint: string, ...arguments_: string[]): Promise<string> =>
    docker('run', '--rm', '--network', 'none', '--entrypoint', entrypoint, image, ...arguments_)

  describe('image configuration', () => {
    containerTest('the entrypoint is mcp-proxy and CMD the documented default command', () => {
      expect(configuration.Entrypoint).toEqual(['mcp-proxy'])
      expect(configuration.Cmd).toEqual(['--host=0.0.0.0', '--port=8000', '--pass-environment', '--', 'comfy-mcp'])
    })

    containerTest('every version pin is surfaced as an OCI label carrying that pin', () => {
      const labelledArguments = pinLabels.map((label) => label.argumentName)
      expect(new Set(labelledArguments)).toEqual(new Set(pins.keys()))
      for (const label of pinLabels) {
        expect(configuration.Labels[label.key]).toBe(pins.get(label.argumentName)?.value)
      }
    })

    containerTest('the Dockerfile ENV pairs are the environment defaults of the image', () => {
      expect(environmentDefaults.length).toBeGreaterThan(0)
      for (const each of environmentDefaults) {
        expect(configuration.Env).toContain(`${each.name}=${each.value}`)
      }
    })
  })

  describe('CLI tools', () => {
    containerTest('mcp-proxy is the entrypoint and reports the pinned version', async () => {
      const output = await runWithDefaultEntrypoint('--version')
      expect(output).toBe(`mcp-proxy ${pin(pins, 'UV_MCP_PROXY_VERSION')}\n`)
    })

    containerTest('mcp-proxy accepts the flags the default command and the topologies rely on', async () => {
      const help = await runWithDefaultEntrypoint('--help')
      for (const flag of ['--host', '--port', '--pass-environment', '--allowed-host']) {
        expect(help).toContain(flag)
      }
    })

    containerTest('comfy-mcp reports the pinned version', async () => {
      const output = await runWithEntrypoint('comfy-mcp', '--version')
      expect(output).toBe(`comfy-mcp ${pin(pins, 'UV_COMFY_MCP_VERSION')}\n`)
    })

    containerTest('comfy-cli reports the pinned version', async () => {
      const output = await runWithEntrypoint('comfy', '--version')
      const envelope = JSON.parse(output) as { version?: unknown; data?: { version?: unknown } }
      expect(envelope.version).toBe(pin(pins, 'UV_COMFY_CLI_VERSION'))
      expect(envelope.data?.version).toBe(pin(pins, 'UV_COMFY_CLI_VERSION'))
    })
  })

  describe('Shared-network topology', () => {
    const accessToken = generateAccessToken()
    // Stands in for the variables an operator passes on to comfy-mcp.
    const forwardedVariable = 'COMFYUI_URL'
    let server: RunningServer

    beforeAll(async () => {
      server = await startServer({
        image,
        topology: 'shared-network',
        environment: { MCP_PROXY_AUTH_TOKEN: accessToken, [forwardedVariable]: 'http://127.0.0.1:8188' },
      })
      await waitUntilHealthy(server, image, accessToken)
    }, testTimeoutMs + readinessTimeoutMs)

    afterAll(async () => {
      await server.stop()
    })

    containerTest('/healthz answers 204 with the access token and 401 without it', async () => {
      await expectHealth(server, image, accessToken)
    })

    containerTest('the legacy SSE endpoint opens an event stream that names its message endpoint', async () => {
      // The stream is endless: the first frame is the endpoint event, and the
      // next line only arrives with the first keep-alive ping seconds later.
      const response = await probe(server, image, {
        method: 'GET',
        url: `${server.baseUrl}/sse`,
        headers: { ...authorizationHeader(accessToken), Accept: 'text/event-stream' },
        readLines: 3,
        timeoutMs: requestTimeoutMs,
      })
      expect(response.status).toBe(200)
      expect(response.headers['content-type']).toContain('text/event-stream')
      expect(response.body).toContain('event: endpoint')
      expect(response.body).toMatch(/data: \/messages\/\?session_id=[0-9a-f]+/)
    })

    containerTest('--pass-environment hands the environment to the server process', async () => {
      const seen = await processesSeeingEnvironment(server, 'comfy-mcp', forwardedVariable)
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.every(Boolean)).toBe(true)
    })

    containerTest('initialize without the access token is rejected with 401', async () => {
      const response = await probe(server, image, {
        method: 'POST',
        url: `${server.baseUrl}/mcp`,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
        timeoutMs: requestTimeoutMs,
      })
      expect(response.status).toBe(401)
    })

    describe('MCP session', () => {
      let session: McpSession

      beforeAll(async () => {
        session = await openMcpSession(server, image, accessToken)
      }, testTimeoutMs)

      containerTest('initialize answers a session id and serverInfo naming comfy-mcp at the pinned version', () => {
        expect(session.sessionId).toBeTruthy()
        expect(session.serverInfo.name).toBe('comfy-mcp')
        expect(session.serverInfo.version).toBe(pin(pins, 'UV_COMFY_MCP_VERSION'))
      })

      containerTest('tools/list advertises named MCP tools', () => {
        // Structural on purpose: the count moves with every upstream release
        // (the upstream README and the running server already disagree).
        expect(session.tools.length).toBeGreaterThan(0)
        for (const tool of session.tools) {
          expect(tool.name.length).toBeGreaterThan(0)
        }
      })

      containerTest('server_info finds comfy-cli at the pinned version', async () => {
        const call = await callTool(session, 'server_info')
        expect(call.exchange.status).toBe(200)
        const reported = valuesUnderKey(call.json, 'comfy_cli_version')
        expect(reported.length).toBeGreaterThan(0)
        for (const version of reported) {
          expect(version).toBe(pin(pins, 'UV_COMFY_CLI_VERSION'))
        }
      })
    })
  })

  describe('Named-service topology', () => {
    const accessToken = generateAccessToken()

    containerTest(
      'a client reaching the proxy by service name is refused until --allowed-host names that host',
      async () => {
        const server = await startServer({
          image,
          topology: 'named-service',
          environment: { MCP_PROXY_AUTH_TOKEN: accessToken },
        })
        try {
          // The first answer is the refusal itself: the Host check comes before
          // the access token.
          const status = await pollUntil(
            async () => (await health(server, image, authorizationHeader(accessToken))).status,
            {
              timeoutMs: readinessTimeoutMs,
            },
          )
          expect(status).toBe(421)
        } finally {
          await server.stop()
        }
      },
    )

    describe('with --allowed-host naming the service', () => {
      let server: RunningServer
      let session: McpSession

      beforeAll(async () => {
        server = await startServer({
          image,
          topology: 'named-service',
          // A Compose `command:` replaces CMD wholesale, so the whole command
          // comes back — the shape the README documents.
          arguments: [
            '--allowed-host=comfy-mcp:8000',
            '--host=0.0.0.0',
            '--port=8000',
            '--pass-environment',
            '--',
            'comfy-mcp',
          ],
          environment: { MCP_PROXY_AUTH_TOKEN: accessToken },
        })
        await waitUntilHealthy(server, image, accessToken)
        session = await openMcpSession(server, image, accessToken)
      }, testTimeoutMs + readinessTimeoutMs)

      afterAll(async () => {
        await server.stop()
      })

      containerTest('/healthz answers 204 with the access token and 401 without it', async () => {
        await expectHealth(server, image, accessToken)
      })

      containerTest('an MCP session opens over the service name', () => {
        expect(session.serverInfo.name).toBe('comfy-mcp')
        expect(session.tools.length).toBeGreaterThan(0)
      })
    })
  })
})
