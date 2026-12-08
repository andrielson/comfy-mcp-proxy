// A minimal MCP client over the Streamable HTTP transport, on top of the HTTP
// probe: initialize, the initialized notification, tools/list and tools/call.
import { probe as defaultProbe, type ProbeRequest, type ProbeResponse } from './http-probe.ts'
import { isRecord, parseJson } from './json.ts'
import type { ProbeTarget } from './topologies.ts'

export type Probe = (target: ProbeTarget, image: string, request: ProbeRequest) => Promise<ProbeResponse>

export interface McpRequestOptions {
  // Per-request timeout forwarded to the HTTP probe; falls back to the probe's
  // default when omitted.
  timeoutMs?: number
}

export interface OpenMcpSessionOptions {
  // HTTP probe used for the session's requests; defaults to the Docker probe.
  probe?: Probe
}

export interface JsonRpcMessage {
  jsonrpc: string
  id?: number
  result?: Record<string, unknown>
  error?: { code: number; message: string }
  method?: string
}

export interface Exchange {
  status: number
  // Header names in lowercase.
  headers: Record<string, string>
  body: string
  // The JSON-RPC message of the response body, if it carries one.
  message: JsonRpcMessage | undefined
}

export interface McpTool {
  name: string
}

export interface McpSession {
  serverInfo: { name: string; version: string }
  // Present in the stateful mode the image defaults to.
  sessionId: string | undefined
  tools: McpTool[]
  // One JSON-RPC request inside the session.
  request: (method: string, params?: Record<string, unknown>, options?: McpRequestOptions) => Promise<Exchange>
}

export interface McpImageContent {
  // MIME type of the image, e.g. image/png.
  mimeType: string
  // Base64-encoded image bytes.
  data: string
}

export interface ToolCall {
  exchange: Exchange
  // Whether the tool reported a failure. Tool-level errors arrive as HTTP 200
  // JSON-RPC results carrying `isError: true`, never as JSON-RPC error objects;
  // defaults to `false` when omitted.
  isError: boolean
  // Every JSON payload of the result, so a value can be looked up wherever
  // the server put it: the parsed text content blocks and the structured
  // content, when there is one.
  json: unknown[]
  // The image content blocks of the result, e.g. the inline PNGs
  // `fetch_outputs` returns alongside its JSON text block.
  images: McpImageContent[]
}

export const authorizationHeader = (accessToken: string | undefined): Record<string, string> =>
  accessToken === undefined ? {} : { Authorization: `Bearer ${accessToken}` }

// Validated field by field first; the cast only narrows what was checked.
const tryParseMessage = (text: string): JsonRpcMessage | undefined => {
  const [parsed] = parseJson(text)
  if (!isRecord(parsed) || typeof parsed.jsonrpc !== 'string') {
    return undefined
  }
  return parsed as unknown as JsonRpcMessage
}

// The JSON-RPC message in a response body: plain JSON, or an SSE frame whose
// `data:` line carries it. An empty body (a notification's 202) yields none.
export const parseJsonRpcMessage = (body: string): JsonRpcMessage | undefined => {
  const trimmed = body.trim()
  if (trimmed === '') {
    return undefined
  }
  const direct = tryParseMessage(trimmed)
  if (direct !== undefined) {
    return direct
  }
  for (const line of trimmed.split('\n')) {
    if (line.startsWith('data:')) {
      const framed = tryParseMessage(line.slice('data:'.length).trim())
      if (framed !== undefined) {
        return framed
      }
    }
  }
  return undefined
}

interface PendingRequest {
  method: string
  // Unset for a notification.
  identifier: number | undefined
  params: Record<string, unknown> | undefined
  timeoutMs?: number
}

const postJson = async (
  target: ProbeTarget,
  image: string,
  accessToken: string | undefined,
  sessionId: string | undefined,
  pending: PendingRequest,
  sendProbe: Probe,
): Promise<Exchange> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    ...authorizationHeader(accessToken),
  }
  if (sessionId !== undefined) {
    headers['mcp-session-id'] = sessionId
  }
  const payload: Record<string, unknown> = { jsonrpc: '2.0', method: pending.method }
  if (pending.identifier !== undefined) {
    payload.id = pending.identifier
  }
  if (pending.params !== undefined) {
    payload.params = pending.params
  }
  const probeRequest: ProbeRequest = {
    method: 'POST',
    url: `${target.baseUrl}/mcp`,
    headers,
    body: JSON.stringify(payload),
    ...(pending.timeoutMs === undefined ? {} : { timeoutMs: pending.timeoutMs }),
  }
  const response = await sendProbe(target, image, probeRequest)
  return {
    status: response.status,
    headers: response.headers,
    body: response.body,
    message: pending.identifier === undefined ? undefined : parseJsonRpcMessage(response.body),
  }
}

const describe = (exchange: Exchange): string => `${exchange.status} ${exchange.body}`

const serverInfoOf = (message: JsonRpcMessage): { name: string; version: string } => {
  const serverInfo = message.result?.serverInfo
  if (!isRecord(serverInfo) || typeof serverInfo.name !== 'string' || typeof serverInfo.version !== 'string') {
    throw new Error(`initialize carried no serverInfo with a name and a version: ${JSON.stringify(message)}`)
  }
  return { name: serverInfo.name, version: serverInfo.version }
}

const toolsOf = (message: JsonRpcMessage): McpTool[] => {
  const tools = message.result?.tools
  return Array.isArray(tools)
    ? tools.filter((tool): tool is McpTool => isRecord(tool) && typeof tool.name === 'string')
    : []
}

// Runs the handshake and lists the tools, so a session comes back ready to
// use and a failed handshake fails at the call site.
export const openMcpSession = async (
  target: ProbeTarget,
  image: string,
  accessToken: string | undefined,
  options?: OpenMcpSessionOptions,
): Promise<McpSession> => {
  const sendProbe = options?.probe ?? defaultProbe
  const initialized = await postJson(
    target,
    image,
    accessToken,
    undefined,
    {
      method: 'initialize',
      identifier: 1,
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'comfy-mcp-proxy-tests', version: '0.0.0' },
      },
    },
    sendProbe,
  )
  if (initialized.status !== 200 || initialized.message?.result === undefined) {
    throw new Error(`initialize answered ${describe(initialized)}`)
  }
  const sessionId = initialized.headers['mcp-session-id']
  let nextIdentifier = 2
  const request = (method: string, params?: Record<string, unknown>, requestOptions?: McpRequestOptions) =>
    postJson(
      target,
      image,
      accessToken,
      sessionId,
      { method, identifier: nextIdentifier++, params, timeoutMs: requestOptions?.timeoutMs },
      sendProbe,
    )

  const acknowledged = await postJson(
    target,
    image,
    accessToken,
    sessionId,
    {
      method: 'notifications/initialized',
      identifier: undefined,
      params: undefined,
    },
    sendProbe,
  )
  if (acknowledged.status !== 202) {
    throw new Error(`notifications/initialized answered ${describe(acknowledged)}`)
  }
  const listed = await request('tools/list', {})
  if (listed.status !== 200) {
    throw new Error(`tools/list answered ${describe(listed)}`)
  }
  return {
    serverInfo: serverInfoOf(initialized.message),
    sessionId,
    tools: toolsOf(listed.message ?? { jsonrpc: '2.0' }),
    request,
  }
}

// `tools/call` for one tool.
export const callTool = async (
  session: McpSession,
  name: string,
  arguments_: Record<string, unknown> = {},
  options?: McpRequestOptions,
): Promise<ToolCall> => {
  const exchange = await session.request('tools/call', { name, arguments: arguments_ }, options)
  const result = exchange.message?.result
  const isError = result?.isError === true
  const json: unknown[] = []
  const images: McpImageContent[] = []
  const content = result?.content
  if (Array.isArray(content)) {
    for (const block of content) {
      if (!isRecord(block)) {
        continue
      }
      if (block.type === 'image') {
        // A well-formed image block carries both fields; malformed ones are
        // skipped rather than guessed at.
        if (typeof block.mimeType === 'string' && typeof block.data === 'string') {
          images.push({ mimeType: block.mimeType, data: block.data })
        }
      } else if (typeof block.text === 'string') {
        json.push(...parseJson(block.text))
      }
    }
  }
  if (isRecord(result?.structuredContent)) {
    json.push(result.structuredContent)
  }
  return { exchange, isError, json, images }
}

// The text of every text content block, joined by newlines — a tool's textual
// output, JSON or plain. Falls back to the JSON-RPC error message and then to
// the raw body, so a failed call always has something to show in diagnostics.
export const toolResultText = (call: ToolCall): string => {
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
