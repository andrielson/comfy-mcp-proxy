// Container suite (live): the Image's contract exercised against a real
// CPU-only ComfyUI through the Tests stack (`tests/compose.yaml`). Every
// expected version comes from the Dockerfiles themselves, never from a literal
// constant in the tests.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { isComposeAvailable, type RunningTestsStack, startTestsStack } from '../helpers/compose.ts'
import { docker } from '../helpers/docker.ts'
import { parseVersionPins, readDockerfile, type VersionPin } from '../helpers/dockerfile.ts'
import { probe } from '../helpers/http-probe.ts'
import { isRecord, valuesUnderKey } from '../helpers/json.ts'
import {
  authorizationHeader,
  callTool,
  type McpRequestOptions,
  type McpSession,
  openMcpSession,
  type ToolCall,
} from '../helpers/mcp-client.ts'
import { pollUntil } from '../helpers/poll-until.ts'
import { comfyuiDockerfilePath } from '../helpers/repository.ts'
import { generateAccessToken, type ProbeTarget } from '../helpers/topologies.ts'

// Docker and the Compose plugin are optional on a developer machine: without
// them the live tests skip with a visible notice. In CI the same situation is
// a failure so a wedged daemon cannot leave a required check green.
const composeAvailable = isComposeAvailable()
if (!composeAvailable) {
  if (process.env.CI !== undefined) {
    throw new Error('docker compose: unavailable in CI, where the live container suite must run')
  }
  console.warn('docker compose: unavailable — the live container suite will skip')
}

// A cold build pulls Python 3.12 uv, clones ComfyUI, installs CPU torch wheels
// and builds the Image.
const buildAndStartTimeoutMs = 20 * 60_000
const readinessTimeoutMs = 60_000
const testTimeoutMs = 60_000
const requestTimeoutMs = 30_000
const teardownTimeoutMs = 60_000

const pin = (pins: ReadonlyMap<string, VersionPin>, name: string): string => {
  const value = pins.get(name)?.value
  if (value === undefined) {
    throw new Error(`the ComfyUI Dockerfile declares no valued ARG ${name}`)
  }
  return value
}

const extractToolText = (call: ToolCall): string => {
  const result = call.exchange.message?.result
  const content = result?.content
  const parts: string[] = []
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isRecord(block) && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
  }
  if (parts.length > 0) {
    return parts.join('\n')
  }
  const rpcError = call.exchange.message?.error?.message
  if (typeof rpcError === 'string' && rpcError.length > 0) {
    return rpcError
  }
  return call.exchange.body
}

const waitUntilProxyReady = async (
  stack: RunningTestsStack,
  service: string,
  target: ProbeTarget,
  image: string,
  accessToken: string,
): Promise<void> => {
  try {
    await pollUntil(
      async () => {
        const response = await probe(target, image, {
          method: 'GET',
          url: `${target.baseUrl}/healthz`,
          headers: authorizationHeader(accessToken),
          timeoutMs: 10_000,
        })
        return response.status === 204 ? true : undefined
      },
      { timeoutMs: readinessTimeoutMs },
    )
  } catch (error) {
    throw new Error(
      `${service} did not answer /healthz with 204 within ${readinessTimeoutMs} ms\nMCP proxy logs:\n${await stack.serviceLogs(service)}`,
      { cause: error },
    )
  }
}

describe.skipIf(!composeAvailable)('Container suite (live Tests stack)', () => {
  const sharedAccessToken = generateAccessToken()
  const sharedService = 'comfy-mcp-shared'

  let stack: RunningTestsStack | undefined
  let comfyuiPins: ReadonlyMap<string, VersionPin> = new Map()
  let sharedTarget: ProbeTarget
  let sharedImage = ''
  let sharedSession: McpSession

  const liveTest = (name: string, body: () => Promise<unknown>, service = sharedService): void =>
    test(
      name,
      async () => {
        try {
          await body()
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (stack !== undefined && !message.includes('MCP proxy logs')) {
            const logs = await stack.serviceLogs(service)
            throw new Error(`${message}\nMCP proxy logs (${service}):\n${logs}`, { cause: error })
          }
          throw error
        }
      },
      testTimeoutMs,
    )

  const callLiveTool = async (
    session: McpSession,
    service: string,
    name: string,
    arguments_: Record<string, unknown> = {},
    options: McpRequestOptions = { timeoutMs: requestTimeoutMs },
  ): Promise<ToolCall> => {
    const call = await callTool(session, name, arguments_, options)
    if (call.exchange.status !== 200 || call.isError) {
      const logs = stack === undefined ? '' : await stack.serviceLogs(service)
      throw new Error(
        `MCP tool ${name} failed (status ${call.exchange.status}, isError=${call.isError})\n` +
          `tool output:\n${extractToolText(call)}\n` +
          `MCP proxy logs (${service}):\n${logs}`,
      )
    }
    return call
  }

  beforeAll(async () => {
    const comfyuiDockerfile = await readDockerfile(comfyuiDockerfilePath)
    comfyuiPins = new Map(parseVersionPins(comfyuiDockerfile).map((each) => [each.name, each]))

    stack = await startTestsStack({
      environment: {
        MCP_PROXY_AUTH_TOKEN_SHARED: sharedAccessToken,
      },
    })
    console.log(`Tests stack project: ${stack.project}`)

    try {
      sharedTarget = await stack.sharedNetworkTarget('comfyui')
      sharedImage = await stack.serviceImage(sharedService)
      await waitUntilProxyReady(stack, sharedService, sharedTarget, sharedImage, sharedAccessToken)
      sharedSession = await openMcpSession(sharedTarget, sharedImage, sharedAccessToken)
    } catch (error) {
      const logs = await stack.serviceLogs(sharedService)
      await stack.stop()
      stack = undefined
      throw new Error(`Tests stack initialization failed\nMCP proxy logs (${sharedService}):\n${logs}`, {
        cause: error,
      })
    }
  }, buildAndStartTimeoutMs)

  afterAll(async () => {
    if (stack !== undefined) {
      await stack.stop()
      stack = undefined
    }
  }, teardownTimeoutMs)

  describe('Tests stack runtime invariants', () => {
    liveTest('ComfyUI is healthy as uid 1000 on an internal network with no published ports', async () => {
      if (stack === undefined) {
        throw new Error('Tests stack is not running')
      }
      const comfyuiContainer = await stack.serviceContainer('comfyui')
      const inspected: unknown = JSON.parse(await docker('inspect', comfyuiContainer))
      if (!Array.isArray(inspected) || inspected.length === 0) {
        throw new Error(`docker inspect returned no container entry for ${comfyuiContainer}`)
      }
      const container = inspected[0] as {
        Config?: { User?: string }
        State?: { Health?: { Status?: string } }
        NetworkSettings?: { Ports?: Record<string, unknown>; Networks?: Record<string, { NetworkID?: string }> }
      }
      expect(container.Config?.User).toBe('1000:1000')
      expect(container.State?.Health?.Status).toBe('healthy')

      const publishedPorts = Object.values(container.NetworkSettings?.Ports ?? {}).filter((binding) => binding !== null)
      expect(publishedPorts).toEqual([])

      const networkNames = Object.keys(container.NetworkSettings?.Networks ?? {})
      expect(networkNames.length).toBeGreaterThan(0)
      for (const networkName of networkNames) {
        const internal = (await docker('network', 'inspect', '--format', '{{.Internal}}', networkName)).trim()
        expect(internal).toBe('true')
      }
    })
  })

  describe('Shared-network topology', () => {
    liveTest('server_info reports ComfyUI running at the loopback default address', async () => {
      const call = await callLiveTool(sharedSession, sharedService, 'server_info')
      const running = valuesUnderKey(call.json, 'running')
      const urls = valuesUnderKey(call.json, 'url')
      expect(running).toContain(true)
      expect(urls).toContain('http://127.0.0.1:8188')
    })

    liveTest('system_stats reports the exact ComfyUI Version pin from tests/Dockerfile.comfyui', async () => {
      const expectedVersion = pin(comfyuiPins, 'COMFYUI_VERSION').replace(/^v/, '')
      const call = await callLiveTool(sharedSession, sharedService, 'system_stats')
      const reportedVersions = valuesUnderKey(call.json, 'comfyui_version')
      expect(reportedVersions.length).toBeGreaterThan(0)
      for (const version of reportedVersions) {
        expect(version).toBe(expectedVersion)
      }
    })

    liveTest('search_models with folder vae returns an empty list before any download', async () => {
      const call = await callLiveTool(sharedSession, sharedService, 'search_models', { folder: 'vae' })
      const payload = call.json.find((entry) => isRecord(entry) && entry.folder === 'vae')
      expect(isRecord(payload)).toBe(true)
      if (!isRecord(payload)) {
        return
      }
      expect(payload.folder).toBe('vae')
      expect(payload.total).toBe(0)
      expect(payload.shown).toBe(0)
      expect(payload.files).toEqual([])
    })
  })
})
