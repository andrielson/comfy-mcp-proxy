// Container suite (live): the Image's contract exercised against a real
// CPU-only ComfyUI through the Tests stack (`tests/compose.yaml`). Every
// expected version comes from the Dockerfiles themselves, never from a literal
// constant in the tests.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import { isComposeAvailable, type RunningTestsStack, startTestsStack } from '../helpers/compose.ts'
import { docker, dockerBytes } from '../helpers/docker.ts'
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
  toolResultText,
} from '../helpers/mcp-client.ts'
import { pollUntil } from '../helpers/poll-until.ts'
import {
  comfyuiDockerfilePath,
  fileServerDummyPath,
  noModelWorkflowPath,
  taesdWorkflowPath,
} from '../helpers/repository.ts'
import { generateAccessToken, type ProbeTarget } from '../helpers/topologies.ts'
import { isWorkflowRunPayload, promptIdOf, runWorkflow } from '../helpers/workflows.ts'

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

// `run_workflow` waits at the tool level for at most this long; it sits under
// the request timeout above, so a hung workflow answers as a tool failure the
// diagnostics can follow up on, never as a dropped connection.
const workflowTimeoutSeconds = 25

// Where the workflow fixtures live inside an Image container once copied in
// with `docker cp` (client-side, so it works against any daemon host).
const workflowsContainerDirectory = '/tmp/comfy-mcp-proxy-tests/workflows'
const workflowsOutputDirectory = '/tmp/comfy-mcp-proxy-tests/outputs'

// The first eight bytes of every PNG file.
const pngSignature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const pin = (pins: ReadonlyMap<string, VersionPin>, name: string): string => {
  const value = pins.get(name)?.value
  if (value === undefined) {
    throw new Error(`the ComfyUI Dockerfile declares no valued ARG ${name}`)
  }
  return value
}

// Every string stored under `key`, flattening the arrays some payloads nest
// their values in (run_workflow's `outputs` is one).
const stringValuesUnderKey = (value: unknown, key: string): string[] =>
  valuesUnderKey(value, key)
    .flatMap((entry) => (Array.isArray(entry) ? entry : [entry]))
    .filter((entry): entry is string => typeof entry === 'string')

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
  const namedAccessToken = generateAccessToken()
  const namedSharedModelsAccessToken = generateAccessToken()

  const sharedService = 'comfy-mcp-shared'
  const namedService = 'comfy-mcp-named'
  const namedSharedModelsService = 'comfy-mcp-named-shared-models'
  const namedAlias = 'comfy-mcp'
  const namedSharedModelsAlias = 'comfy-mcp-shared-models'
  const fileServerService = 'file-server'
  const basedirVolume = 'comfyui-basedir'

  let stack: RunningTestsStack | undefined
  let comfyuiPins: ReadonlyMap<string, VersionPin> = new Map()
  let sharedTarget: ProbeTarget
  let namedTarget: ProbeTarget
  let namedSharedModelsTarget: ProbeTarget
  let sharedImage = ''
  let namedImage = ''
  let namedSharedModelsImage = ''
  let fileServerImage = ''
  let sharedSession: McpSession
  let namedSession: McpSession
  let namedSharedModelsSession: McpSession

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
          `tool output:\n${toolResultText(call)}\n` +
          `MCP proxy logs (${service}):\n${logs}`,
      )
    }
    return call
  }

  const readServedAsset = (filename: string): Promise<Uint8Array> =>
    dockerBytes('run', '--rm', '--entrypoint', 'cat', fileServerImage, `/usr/share/nginx/html/${filename}`)

  const runLiveWorkflow = async (session: McpSession, service: string, workflowName: string): Promise<ToolCall> => {
    // A local snapshot, so the diagnostics callback reads as defined even
    // though `stack` itself is a mutable module binding.
    const runningStack = stack
    return runWorkflow(session, `${workflowsContainerDirectory}/${workflowName}`, {
      workflowTimeoutSeconds,
      requestTimeoutMs,
      logs:
        runningStack === undefined
          ? undefined
          : async () => {
              return await runningStack.serviceLogs(service)
            },
    })
  }

  beforeAll(async () => {
    const comfyuiDockerfile = await readDockerfile(comfyuiDockerfilePath)
    comfyuiPins = new Map(parseVersionPins(comfyuiDockerfile).map((each) => [each.name, each]))

    stack = await startTestsStack({
      environment: {
        MCP_PROXY_AUTH_TOKEN_SHARED: sharedAccessToken,
        MCP_PROXY_AUTH_TOKEN_NAMED: namedAccessToken,
        MCP_PROXY_AUTH_TOKEN_NAMED_SHARED_MODELS: namedSharedModelsAccessToken,
      },
    })
    console.log(`Tests stack project: ${stack.project}`)

    try {
      sharedTarget = await stack.sharedNetworkTarget('comfyui')
      namedTarget = await stack.namedServiceTarget(namedAlias)
      namedSharedModelsTarget = await stack.namedServiceTarget(namedSharedModelsAlias)

      sharedImage = await stack.serviceImage(sharedService)
      namedImage = await stack.serviceImage(namedService)
      namedSharedModelsImage = await stack.serviceImage(namedSharedModelsService)
      fileServerImage = await stack.serviceImage(fileServerService)

      await Promise.all([
        waitUntilProxyReady(stack, sharedService, sharedTarget, sharedImage, sharedAccessToken),
        waitUntilProxyReady(stack, namedService, namedTarget, namedImage, namedAccessToken),
        waitUntilProxyReady(
          stack,
          namedSharedModelsService,
          namedSharedModelsTarget,
          namedSharedModelsImage,
          namedSharedModelsAccessToken,
        ),
      ])

      sharedSession = await openMcpSession(sharedTarget, sharedImage, sharedAccessToken)
      namedSession = await openMcpSession(namedTarget, namedImage, namedAccessToken)
      namedSharedModelsSession = await openMcpSession(
        namedSharedModelsTarget,
        namedSharedModelsImage,
        namedSharedModelsAccessToken,
      )

      // The workflow fixtures travel to each Image container through the Docker
      // CLI itself — a client-side transfer, never a bind mount from the
      // repository, so the suite also works against a remote daemon host.
      await stack.copyIntoService(sharedService, noModelWorkflowPath, workflowsContainerDirectory)
      await stack.copyIntoService(sharedService, taesdWorkflowPath, workflowsContainerDirectory)
      await stack.copyIntoService(namedService, noModelWorkflowPath, workflowsContainerDirectory)
      await stack.copyIntoService(namedSharedModelsService, noModelWorkflowPath, workflowsContainerDirectory)
    } catch (error) {
      const logs = await stack.serviceLogs()
      await stack.stop()
      stack = undefined
      throw new Error(`Tests stack initialization failed\nMCP proxy logs:\n${logs}`, {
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

    liveTest('both Named-service Image services run on the internal network with no published ports', async () => {
      if (stack === undefined) {
        throw new Error('Tests stack is not running')
      }
      for (const service of [namedService, namedSharedModelsService]) {
        const containerName = await stack.serviceContainer(service)
        const inspected: unknown = JSON.parse(await docker('inspect', containerName))
        if (!Array.isArray(inspected) || inspected.length === 0) {
          throw new Error(`docker inspect returned no container entry for ${containerName}`)
        }
        const container = inspected[0] as {
          NetworkSettings?: { Ports?: Record<string, unknown>; Networks?: Record<string, unknown> }
        }
        const publishedPorts = Object.values(container.NetworkSettings?.Ports ?? {}).filter(
          (binding) => binding !== null,
        )
        expect(publishedPorts).toEqual([])

        const networkNames = Object.keys(container.NetworkSettings?.Networks ?? {})
        expect(networkNames.length).toBeGreaterThan(0)
        for (const networkName of networkNames) {
          const internal = (await docker('network', 'inspect', '--format', '{{.Internal}}', networkName)).trim()
          expect(internal).toBe('true')
        }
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

    liveTest('download_model writes the dummy fixture into the Shared models directory with exact bytes', async () => {
      if (stack === undefined) {
        throw new Error('Tests stack is not running')
      }
      const expectedBytes = await Bun.file(fileServerDummyPath).bytes()
      const servedBytes = await readServedAsset('dummy.safetensors')
      expect(servedBytes).toEqual(expectedBytes)

      const filename = 'shared-dummy.safetensors'
      const call = await callLiveTool(sharedSession, sharedService, 'download_model', {
        url: 'http://file-server/dummy.safetensors',
        relative_path: 'models/vae',
        filename,
        wait: true,
      })

      const payload = call.json.find((entry) => isRecord(entry) && typeof entry.status === 'string')
      expect(isRecord(payload)).toBe(true)
      if (!isRecord(payload)) {
        return
      }
      expect(payload.status).toBe('completed')
      expect(payload.completed_bytes).toBe(expectedBytes.byteLength)
      expect(payload.total_bytes).toBe(expectedBytes.byteLength)
      expect(payload.dest).toBe(`/root/comfy/ComfyUI/models/vae/${filename}`)

      const volumeBytes = await stack.readVolumeFile(basedirVolume, `models/vae/${filename}`, fileServerImage)
      expect(volumeBytes).toEqual(expectedBytes)
    })

    liveTest('search_models with folder vae lists the downloaded dummy file with no ComfyUI restart', async () => {
      const call = await callLiveTool(sharedSession, sharedService, 'search_models', { folder: 'vae' })
      const payload = call.json.find((entry) => isRecord(entry) && entry.folder === 'vae')
      expect(isRecord(payload)).toBe(true)
      if (!isRecord(payload)) {
        return
      }
      expect(valuesUnderKey(payload.files, 'name')).toContain('shared-dummy.safetensors')
    })

    liveTest('download_model refuses a relative_path outside models', async () => {
      const call = await callTool(
        sharedSession,
        'download_model',
        {
          url: 'http://file-server/dummy.safetensors',
          relative_path: 'custom_nodes',
          filename: 'blocked.safetensors',
          wait: true,
        },
        { timeoutMs: requestTimeoutMs },
      )
      expect(call.exchange.status).toBe(200)
      expect(call.isError).toBe(true)
    })

    liveTest('download_model fetches both TAESD files into models/vae_approx with exact bytes', async () => {
      if (stack === undefined) {
        throw new Error('Tests stack is not running')
      }
      const taesdFiles = ['taesd_encoder.pth', 'taesd_decoder.pth'] as const

      for (const filename of taesdFiles) {
        const servedBytes = await readServedAsset(filename)
        expect(servedBytes.byteLength).toBeGreaterThan(0)

        const call = await callLiveTool(sharedSession, sharedService, 'download_model', {
          url: `http://file-server/${filename}`,
          relative_path: 'models/vae_approx',
          filename,
          wait: true,
        })

        const payload = call.json.find((entry) => isRecord(entry) && typeof entry.status === 'string')
        expect(isRecord(payload)).toBe(true)
        if (!isRecord(payload)) {
          return
        }
        expect(payload.status).toBe('completed')
        expect(payload.completed_bytes).toBe(servedBytes.byteLength)
        expect(payload.total_bytes).toBe(servedBytes.byteLength)
        expect(payload.dest).toBe(`/root/comfy/ComfyUI/models/vae_approx/${filename}`)

        const volumeBytes = await stack.readVolumeFile(basedirVolume, `models/vae_approx/${filename}`, fileServerImage)
        expect(volumeBytes).toEqual(servedBytes)
      }

      const listed = await callLiveTool(sharedSession, sharedService, 'search_models', { folder: 'vae_approx' })
      const payload = listed.json.find((entry) => isRecord(entry) && entry.folder === 'vae_approx')
      expect(isRecord(payload)).toBe(true)
      if (!isRecord(payload)) {
        return
      }
      const listedNames = valuesUnderKey(payload.files, 'name')
      expect(listedNames).toContain('taesd_encoder.pth')
      expect(listedNames).toContain('taesd_decoder.pth')
    })

    describe('workflow execution', () => {
      liveTest(
        'run_workflow completes the model-free workflow with /view output URLs, and fetch_outputs returns a valid PNG',
        async () => {
          const startedAt = Date.now()
          const run = await runLiveWorkflow(sharedSession, sharedService, 'no-model.json')
          console.log(`run_workflow (model-free) took ${Date.now() - startedAt} ms`)

          const payload = run.json.find(isWorkflowRunPayload)
          expect(isWorkflowRunPayload(payload)).toBe(true)
          if (!isWorkflowRunPayload(payload)) {
            return
          }
          expect(payload.status).toBe('completed')
          const promptId = promptIdOf(run)
          expect(typeof promptId).toBe('string')

          // The outputs name ComfyUI's /view endpoint, reached at the loopback
          // the Shared-network topology runs ComfyUI on.
          const outputUrls = stringValuesUnderKey(payload, 'outputs')
          expect(outputUrls.length).toBeGreaterThan(0)
          for (const url of outputUrls) {
            expect(url.startsWith('http://127.0.0.1:8188/view?')).toBe(true)
          }
          expect(outputUrls.some((url) => url.includes('filename=no-model'))).toBe(true)

          // The same outputs come back through fetch_outputs as inline PNG
          // image blocks carrying a real PNG file's leading bytes.
          const fetched = await callLiveTool(sharedSession, sharedService, 'fetch_outputs', {
            prompt_id: promptId,
            out_dir: `${workflowsOutputDirectory}/no-model`,
            inline_images: true,
          })
          const fetchedPayload = fetched.json.find((entry) => isRecord(entry) && entry.prompt_id === promptId)
          expect(isRecord(fetchedPayload)).toBe(true)
          expect(
            stringValuesUnderKey(fetchedPayload, 'url').some((url) => url.startsWith('http://127.0.0.1:8188/view?')),
          ).toBe(true)
          expect(fetched.images.length).toBeGreaterThan(0)
          for (const image of fetched.images) {
            expect(image.mimeType).toBe('image/png')
            const bytes = Uint8Array.from(atob(image.data), (character) => character.charCodeAt(0))
            expect(bytes.length).toBeGreaterThanOrEqual(pngSignature.byteLength)
            expect(Array.from(bytes.subarray(0, pngSignature.byteLength))).toEqual(Array.from(pngSignature))
          }
        },
      )

      liveTest(
        'run_workflow completes the TAESD workflow, loading the downloaded root-owned files as uid 1000',
        async () => {
          const startedAt = Date.now()
          const run = await runLiveWorkflow(sharedSession, sharedService, 'taesd.json')
          console.log(`run_workflow (TAESD) took ${Date.now() - startedAt} ms`)

          const payload = run.json.find(isWorkflowRunPayload)
          expect(isWorkflowRunPayload(payload)).toBe(true)
          if (!isWorkflowRunPayload(payload)) {
            return
          }
          expect(payload.status).toBe('completed')
          expect(stringValuesUnderKey(payload, 'host')).toContain('127.0.0.1')

          // The VAELoader node executed: ComfyUI — running as uid 1000, as the
          // stack invariant above asserts — loaded the root-owned taesd files
          // that arrived through download_model, without a restart.
          const executedNodeIds = valuesUnderKey(payload, 'executed_node_ids')
            .flatMap((entry) => (Array.isArray(entry) ? entry : [entry]))
            .map((id) => String(id))
          expect(executedNodeIds).toContain('1')

          const outputUrls = stringValuesUnderKey(payload, 'outputs')
          expect(outputUrls.length).toBeGreaterThan(0)
          expect(
            outputUrls.some((url) => url.startsWith('http://127.0.0.1:8188/view?') && url.includes('filename=taesd')),
          ).toBe(true)
        },
      )
    })
  })

  describe('Named-service topology (without COMFY_MCP_REMOTE_SHARED_MODELS)', () => {
    liveTest(
      'download_model is refused with isError and writes nothing to the base-directory volume',
      async () => {
        if (stack === undefined) {
          throw new Error('Tests stack is not running')
        }
        const filename = 'named-refused.safetensors'
        const entriesBefore = await stack.listVolumeEntries(basedirVolume, 'models', fileServerImage)

        const call = await callTool(
          namedSession,
          'download_model',
          {
            url: 'http://file-server/dummy.safetensors',
            relative_path: 'models/vae',
            filename,
            wait: true,
          },
          { timeoutMs: requestTimeoutMs },
        )
        expect(call.exchange.status).toBe(200)
        expect(call.isError).toBe(true)

        const entriesAfter = await stack.listVolumeEntries(basedirVolume, 'models', fileServerImage)
        expect(entriesAfter).toEqual(entriesBefore)
        expect(entriesAfter).not.toContain(`models/vae/${filename}`)
      },
      namedService,
    )

    liveTest(
      'run_workflow completes the model-free workflow against the remote ComfyUI service',
      async () => {
        const startedAt = Date.now()
        const run = await runLiveWorkflow(namedSession, namedService, 'no-model.json')
        console.log(`run_workflow (Named-service, model-free) took ${Date.now() - startedAt} ms`)

        const payload = run.json.find(isWorkflowRunPayload)
        expect(isWorkflowRunPayload(payload)).toBe(true)
        if (!isWorkflowRunPayload(payload)) {
          return
        }
        expect(payload.status).toBe('completed')
        expect(stringValuesUnderKey(payload, 'host')).toContain('comfyui')

        const outputUrls = stringValuesUnderKey(payload, 'outputs')
        expect(outputUrls.length).toBeGreaterThan(0)
        for (const url of outputUrls) {
          expect(url.startsWith('http://comfyui:8188/view?')).toBe(true)
        }
        expect(outputUrls.some((url) => url.includes('filename=no-model'))).toBe(true)
      },
      namedService,
    )
  })

  describe('Named-service topology (with COMFY_MCP_REMOTE_SHARED_MODELS=1)', () => {
    liveTest(
      'download_model writes the dummy fixture under a unique filename into the Shared models directory with exact bytes',
      async () => {
        if (stack === undefined) {
          throw new Error('Tests stack is not running')
        }
        const expectedBytes = await Bun.file(fileServerDummyPath).bytes()
        const servedBytes = await readServedAsset('dummy.safetensors')
        expect(servedBytes).toEqual(expectedBytes)

        const filename = 'named-shared-dummy.safetensors'
        const call = await callLiveTool(namedSharedModelsSession, namedSharedModelsService, 'download_model', {
          url: 'http://file-server/dummy.safetensors',
          relative_path: 'models/vae',
          filename,
          wait: true,
        })

        const payload = call.json.find((entry) => isRecord(entry) && typeof entry.status === 'string')
        expect(isRecord(payload)).toBe(true)
        if (!isRecord(payload)) {
          return
        }
        expect(payload.status).toBe('completed')
        expect(payload.completed_bytes).toBe(expectedBytes.byteLength)
        expect(payload.total_bytes).toBe(expectedBytes.byteLength)
        expect(payload.dest).toBe(`/root/comfy/ComfyUI/models/vae/${filename}`)

        const volumeBytes = await stack.readVolumeFile(basedirVolume, `models/vae/${filename}`, fileServerImage)
        expect(volumeBytes).toEqual(expectedBytes)
      },
      namedSharedModelsService,
    )

    liveTest(
      'run_workflow completes the model-free workflow against the remote ComfyUI service',
      async () => {
        const startedAt = Date.now()
        const run = await runLiveWorkflow(namedSharedModelsSession, namedSharedModelsService, 'no-model.json')
        console.log(`run_workflow (Named-service + shared models, model-free) took ${Date.now() - startedAt} ms`)

        const payload = run.json.find(isWorkflowRunPayload)
        expect(isWorkflowRunPayload(payload)).toBe(true)
        if (!isWorkflowRunPayload(payload)) {
          return
        }
        expect(payload.status).toBe('completed')
        expect(stringValuesUnderKey(payload, 'host')).toContain('comfyui')

        const outputUrls = stringValuesUnderKey(payload, 'outputs')
        expect(outputUrls.length).toBeGreaterThan(0)
        for (const url of outputUrls) {
          expect(url.startsWith('http://comfyui:8188/view?')).toBe(true)
        }
        expect(outputUrls.some((url) => url.includes('filename=no-model'))).toBe(true)
      },
      namedSharedModelsService,
    )
  })
})
