// Unit suite for the MCP client helper: message parsing, auth headers,
// tool-call result extraction, and per-request timeout forwarding.
import { describe, expect, test } from 'bun:test'

import type { ProbeRequest, ProbeResponse } from '../helpers/http-probe.ts'
import {
  authorizationHeader,
  callTool,
  type Exchange,
  type McpSession,
  openMcpSession,
  parseJsonRpcMessage,
  type ToolCall,
  toolResultText,
} from '../helpers/mcp-client.ts'
import type { ProbeTarget } from '../helpers/topologies.ts'

const message = { jsonrpc: '2.0', id: 2, result: { tools: [] } }

const stubTarget: ProbeTarget = {
  baseUrl: 'http://127.0.0.1:8000',
  host: '127.0.0.1',
  clientNetworkArguments: [],
}

// Records every ProbeRequest sent by a session and answers the handshake plus
// any subsequent method call with a canned JSON-RPC result.
const recordingProbe = (
  toolResult: Record<string, unknown> = { content: [{ type: 'text', text: '{"ok":true}' }] },
): {
  requests: ProbeRequest[]
  probe: (target: ProbeTarget, image: string, request: ProbeRequest) => Promise<ProbeResponse>
} => {
  const requests: ProbeRequest[] = []
  const probe = async (_target: ProbeTarget, _image: string, request: ProbeRequest): Promise<ProbeResponse> => {
    requests.push(request)
    const body = JSON.parse(request.body ?? '{}') as { id?: number; method?: string }
    if (body.method === 'initialize') {
      return {
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'session-1' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: { serverInfo: { name: 'comfy-mcp', version: '0.11.0' } },
        }),
      }
    }
    if (body.method === 'notifications/initialized') {
      return { status: 202, headers: {}, body: '' }
    }
    if (body.method === 'tools/list') {
      return {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'download_model' }] } }),
      }
    }
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: body.id, result: toolResult }),
    }
  }
  return { requests, probe }
}

const stubSession = (result: Record<string, unknown> | undefined): McpSession => ({
  serverInfo: { name: 'comfy-mcp', version: '0.11.0' },
  sessionId: 'session-1',
  tools: [],
  request: async (): Promise<Exchange> => {
    const body = result === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: 2, result })
    return {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body,
      message: result === undefined ? undefined : { jsonrpc: '2.0', id: 2, result },
    }
  },
})

describe('parseJsonRpcMessage', () => {
  test('reads a plain JSON body', () => {
    expect(parseJsonRpcMessage(JSON.stringify(message))).toEqual(message)
  })

  test('reads the data line of an SSE frame', () => {
    const frame = `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`
    expect(parseJsonRpcMessage(frame)).toEqual(message)
  })

  test('yields nothing for an empty body (a notification has no response)', () => {
    expect(parseJsonRpcMessage('')).toBeUndefined()
    expect(parseJsonRpcMessage(' \n')).toBeUndefined()
  })

  test('yields nothing for JSON that is not a JSON-RPC message', () => {
    expect(parseJsonRpcMessage('{"ok":true}')).toBeUndefined()
    expect(parseJsonRpcMessage('[1,2]')).toBeUndefined()
  })
})

describe('authorizationHeader', () => {
  test('is empty without an access token and a bearer header with one', () => {
    expect(authorizationHeader(undefined)).toEqual({})
    expect(authorizationHeader('secret')).toEqual({ Authorization: 'Bearer secret' })
  })
})

describe('callTool', () => {
  test('surfaces isError as true when the tool result sets isError: true', async () => {
    const session = stubSession({
      isError: true,
      content: [{ type: 'text', text: "relative_path must start with 'models'" }],
    })
    const call = await callTool(session, 'download_model', { relative_path: 'other' })
    expect(call.isError).toBe(true)
    expect(call.json).toEqual([])
    expect(call.images).toEqual([])
  })

  test('surfaces isError as false when the tool result sets isError: false', async () => {
    const session = stubSession({
      isError: false,
      content: [{ type: 'text', text: '{"status":"completed"}' }],
    })
    const call = await callTool(session, 'download_model')
    expect(call.isError).toBe(false)
  })

  test('defaults isError to false when omitted or when no result is present', async () => {
    const omitted = await callTool(stubSession({ content: [{ type: 'text', text: '{"ok":true}' }] }), 'server_info')
    expect(omitted.isError).toBe(false)

    const absent = await callTool(stubSession(undefined), 'server_info')
    expect(absent.isError).toBe(false)
  })

  test('extracts image content blocks and ignores non-image or malformed blocks', async () => {
    const session = stubSession({
      content: [
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=', annotations: { audience: ['user'] } },
        { type: 'audio', mimeType: 'audio/wav', data: 'UklGR' },
        { type: 'image', mimeType: 'image/png' },
        { type: 'image', data: 'missing-mime' },
        { type: 'image', mimeType: 'image/jpeg', data: '/9j/4AAQ' },
        null,
      ],
    })
    const call = await callTool(session, 'fetch_outputs')
    expect(call.isError).toBe(false)
    expect(call.images).toEqual([
      { mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      { mimeType: 'image/jpeg', data: '/9j/4AAQ' },
    ])
  })

  test('extracts mixed text JSON, plain text, image blocks, and structuredContent together', async () => {
    const metadata = {
      prompt_id: 'prompt-1',
      out_dir: '/tmp/out',
      files: [{ url: 'http://127.0.0.1:8188/view', size: 384 }],
    }
    const structured = { prompt_id: 'prompt-1', count: 1 }
    const session = stubSession({
      isError: false,
      content: [
        { type: 'text', text: JSON.stringify(metadata) },
        { type: 'text', text: 'saved 1 image' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
      ],
      structuredContent: structured,
    })
    const call = await callTool(session, 'fetch_outputs', { prompt_id: 'prompt-1', include_images: true })
    expect(call.isError).toBe(false)
    expect(call.json).toEqual([metadata, structured])
    expect(call.images).toEqual([{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }])
  })

  test('returns an empty images list when no image content blocks are present', async () => {
    const textOnly = await callTool(stubSession({ content: [{ type: 'text', text: '{"ok":true}' }] }), 'server_info')
    expect(textOnly.images).toEqual([])

    const absent = await callTool(stubSession(undefined), 'server_info')
    expect(absent.images).toEqual([])
  })
})

describe('toolResultText', () => {
  const callOf = (result: Record<string, unknown> | undefined, body = ''): ToolCall => ({
    exchange: {
      status: 200,
      headers: { 'content-type': 'application/json' },
      body,
      message: result === undefined ? undefined : { jsonrpc: '2.0', id: 2, result },
    },
    isError: result?.isError === true,
    json: [],
    images: [],
  })

  test('joins the text of every text content block', () => {
    const call = callOf({
      isError: true,
      content: [
        { type: 'text', text: 'workflow failed' },
        { type: 'image', mimeType: 'image/png', data: 'ignored' },
        { type: 'text', text: 'node 3 raised' },
      ],
    })
    expect(toolResultText(call)).toBe('workflow failed\nnode 3 raised')
  })

  test('falls back to the JSON-RPC error message when the result carries no text', () => {
    const call: ToolCall = {
      exchange: {
        status: 200,
        headers: {},
        body: '{"jsonrpc":"2.0","id":2,"error":{"code":-32603,"message":"internal error"}}',
        message: { jsonrpc: '2.0', id: 2, error: { code: -32603, message: 'internal error' } },
      },
      isError: false,
      json: [],
      images: [],
    }
    expect(toolResultText(call)).toBe('internal error')
  })

  test('falls back to the raw body and yields the empty string when there is nothing else', () => {
    const raw = callOf(undefined, 'not json at all')
    expect(toolResultText(raw)).toBe('not json at all')
    expect(toolResultText(callOf({ content: [{ type: 'image', mimeType: 'image/png', data: 'aGk=' }] }))).toBe('')
  })
})

describe('per-request timeout', () => {
  test('session.request forwards timeoutMs to the HTTP probe and leaves it unset by default', async () => {
    const { requests, probe } = recordingProbe()
    const session = await openMcpSession(stubTarget, 'comfy-mcp-proxy:test', undefined, { probe })

    await session.request('ping')
    expect(requests.at(-1)?.timeoutMs).toBeUndefined()

    await session.request('ping', {}, { timeoutMs: 45_000 })
    expect(requests.at(-1)?.timeoutMs).toBe(45_000)
  })

  test('callTool forwards timeoutMs through the session to the HTTP probe and leaves it unset by default', async () => {
    const { requests, probe } = recordingProbe({
      content: [{ type: 'text', text: '{"status":"completed"}' }],
    })
    const session = await openMcpSession(stubTarget, 'comfy-mcp-proxy:test', undefined, { probe })

    await callTool(session, 'download_model', { relative_path: 'models/vae' })
    expect(requests.at(-1)?.timeoutMs).toBeUndefined()

    const call = await callTool(session, 'download_model', { relative_path: 'models/vae' }, { timeoutMs: 60_000 })
    expect(requests.at(-1)?.timeoutMs).toBe(60_000)
    expect(call.isError).toBe(false)
    expect(call.json).toEqual([{ status: 'completed' }])
  })
})
