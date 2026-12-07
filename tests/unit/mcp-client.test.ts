// Unit suite for the parsing half of the MCP client: the message extraction
// from a response body, which is the only non-trivial logic in it.
import { describe, expect, test } from 'bun:test'

import { authorizationHeader, parseJsonRpcMessage } from '../helpers/mcp-client.ts'

const message = { jsonrpc: '2.0', id: 2, result: { tools: [] } }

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
