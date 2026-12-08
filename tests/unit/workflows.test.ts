// Unit suite for the workflow execution helper: the `run_workflow` call with
// its failure diagnostics — the `job` (action "error") follow-up, and a
// failure message that carries the tool's error text, the follow-up verdict
// and the MCP proxy logs — tested against a scripted MCP session, with no
// Docker and no live ComfyUI.
import { describe, expect, test } from 'bun:test'

import { isRecord, parseJson } from '../helpers/json.ts'
import type { Exchange, McpSession, ToolCall } from '../helpers/mcp-client.ts'
import { noModelWorkflowPath, taesdWorkflowPath } from '../helpers/repository.ts'
import { promptIdOf, runWorkflow } from '../helpers/workflows.ts'

interface RecordedRequest {
  method: string
  params: Record<string, unknown> | undefined
}

// A session that records every request and answers each method from a script.
const scriptedSession = (
  answer: (request: RecordedRequest) => { status?: number; result?: Record<string, unknown> },
): {
  session: McpSession
  requests: RecordedRequest[]
  timeoutTrace: (number | undefined)[]
} => {
  const requests: RecordedRequest[] = []
  const timeoutTrace: (number | undefined)[] = []
  const session: McpSession = {
    serverInfo: { name: 'comfy-mcp', version: '0.11.0' },
    sessionId: 'session-1',
    tools: [],
    request: async (method, params, options): Promise<Exchange> => {
      requests.push({ method, params })
      timeoutTrace.push(options?.timeoutMs)
      const response = answer({ method, params })
      const result = response.result
      const status = response.status ?? 200
      const body = result === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: 3, result })
      return {
        status,
        headers: { 'content-type': 'application/json' },
        body,
        message: result === undefined ? undefined : { jsonrpc: '2.0', id: 3, result },
      }
    },
  }
  return { session, requests, timeoutTrace }
}

const textResult = (text: string, isError = false): Record<string, unknown> => ({
  isError,
  content: [{ type: 'text', text }],
})

// Builds a ToolCall by hand, for the exported helpers that take one. The JSON
// payloads are parsed from the text blocks the way the real callTool does.
const callOf = (result: Record<string, unknown> | undefined, status = 200, body = ''): ToolCall => {
  const json: unknown[] = []
  const content = result?.content
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isRecord(block) && typeof block.text === 'string') {
        json.push(...parseJson(block.text))
      }
    }
  }
  return {
    exchange: {
      status,
      headers: { 'content-type': 'application/json' },
      body,
      message: result === undefined ? undefined : { jsonrpc: '2.0', id: 3, result },
    },
    isError: result?.isError === true,
    json,
    images: [],
  }
}

// Captures the error a failing runWorkflow throws, and fails the test itself
// when the call unexpectedly succeeds.
const failureOf = async (run: Promise<ToolCall>): Promise<Error> => {
  try {
    await run
  } catch (error) {
    return error as Error
  }
  throw new Error('expected runWorkflow to fail, but it succeeded')
}

describe('runWorkflow', () => {
  test('returns the successful call untouched and never asks job for details', async () => {
    const { session, requests } = scriptedSession(() => ({
      result: textResult('{"status":"completed","prompt_id":"p-1","outputs":["http://127.0.0.1:8188/view"]}'),
    }))

    const call = await runWorkflow(session, '/tmp/workflows/no-model.json')

    expect(call.isError).toBe(false)
    expect(call.json).toEqual([{ status: 'completed', prompt_id: 'p-1', outputs: ['http://127.0.0.1:8188/view'] }])
    expect(requests.length).toBe(1)
    expect(requests[0]?.method).toBe('tools/call')
  })

  test('follows a plain-text comfy-mcp timeout error containing prompt_id prose directly with job action error', async () => {
    const { session, requests } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return {
          result: textResult(
            '{"prompt_id":"p-timeout","status":"error","error":{"exception_type":"RuntimeError","exception_message":"shape mismatch","node_type":"VAELoader"}}',
          ),
        }
      }
      return {
        result: textResult(
          "comfy-cli timed out after 25.0s: comfy run --workflow /tmp/workflows/taesd.json --wait. The run was already submitted as prompt_id 'p-timeout' and was NOT cancelled.",
          true,
        ),
      }
    })
    const logs = async (): Promise<string> => 'comfy-mcp-shared-1 | proxy log line'

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/taesd.json', { logs }))

    expect(failure).toBeInstanceOf(Error)
    expect(requests.map((request) => request.params)).toEqual([
      { name: 'run_workflow', arguments: { workflow_path: '/tmp/workflows/taesd.json' } },
      { name: 'job', arguments: { action: 'error', prompt_id: 'p-timeout' } },
    ])
    expect(failure.message).toContain('MCP tool run_workflow failed')
    expect(failure.message).toContain('/tmp/workflows/taesd.json')
    expect(failure.message).toContain('comfy-cli timed out after 25.0s')
    expect(failure.message).toContain('shape mismatch')
    expect(failure.message).toContain('MCP proxy logs:')
    expect(failure.message).toContain('proxy log line')
  })

  test('resolves prompt_id through job action queue when a plain-text comfy-mcp execution error omits it, then calls job action error', async () => {
    const { session, requests, timeoutTrace } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      const arguments_ = isRecord(params) && isRecord(params.arguments) ? params.arguments : undefined
      if (name === 'job' && arguments_?.action === 'queue') {
        return {
          result: textResult(
            JSON.stringify({
              host: '127.0.0.1',
              port: 8188,
              where: 'local',
              count: 2,
              jobs: [
                {
                  prompt_id: 'p-exec-err',
                  status: 'error',
                  workflow_path: '/tmp/workflows/taesd.json',
                  error_code: 'execution_error',
                  where: 'local',
                },
                {
                  prompt_id: 'p-earlier',
                  status: 'completed',
                  workflow_path: '/tmp/workflows/no-model.json',
                  where: 'local',
                },
              ],
            }),
          ),
        }
      }
      if (name === 'job' && arguments_?.action === 'error') {
        return {
          result: textResult(
            '{"prompt_id":"p-exec-err","status":"error","error":{"exception_type":"ValueError","exception_message":"missing vae taesd","node_id":"1","node_type":"VAELoader"}}',
          ),
        }
      }
      return {
        result: textResult(
          'comfy run --workflow /tmp/workflows/taesd.json --wait failed [execution_error]: Node 1 (VAELoader) failed',
          true,
        ),
      }
    })
    const logs = async (): Promise<string> => 'comfy-mcp-shared-1 | proxy log line'

    const failure = await failureOf(
      runWorkflow(session, '/tmp/workflows/taesd.json', { logs, requestTimeoutMs: 45_000 }),
    )

    expect(requests.map((request) => request.params)).toEqual([
      { name: 'run_workflow', arguments: { workflow_path: '/tmp/workflows/taesd.json' } },
      { name: 'job', arguments: { action: 'queue' } },
      { name: 'job', arguments: { action: 'error', prompt_id: 'p-exec-err' } },
    ])
    expect(timeoutTrace).toEqual([45_000, 45_000, 45_000])
    expect(failure.message).toContain('failed [execution_error]')
    expect(failure.message).toContain('missing vae taesd')
    expect(failure.message).toContain('proxy log line')
  })

  test('falls back to the newest errored job in queue when workflow_path is absent on server history rows', async () => {
    const { session, requests } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      const arguments_ = isRecord(params) && isRecord(params.arguments) ? params.arguments : undefined
      if (name === 'job' && arguments_?.action === 'queue') {
        return {
          result: textResult(
            JSON.stringify({
              jobs: [
                { prompt_id: 'p-history-err', status: 'error', workflow_path: null },
                { prompt_id: 'p-older-ok', status: 'completed', workflow_path: '/tmp/workflows/no-model.json' },
              ],
            }),
          ),
        }
      }
      if (name === 'job' && arguments_?.action === 'error') {
        return {
          result: textResult('{"prompt_id":"p-history-err","status":"error","error":{"exception_message":"boom"}}'),
        }
      }
      return {
        result: textResult(
          'comfy run --workflow /tmp/workflows/taesd.json --wait failed [execution_error]: boom',
          true,
        ),
      }
    })

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/taesd.json'))

    expect(requests.map((request) => request.params)).toEqual([
      { name: 'run_workflow', arguments: { workflow_path: '/tmp/workflows/taesd.json' } },
      { name: 'job', arguments: { action: 'queue' } },
      { name: 'job', arguments: { action: 'error', prompt_id: 'p-history-err' } },
    ])
    expect(failure.message).toContain('boom')
  })

  test('does not misattribute an unrelated completed job when run_workflow fails before submission', async () => {
    const { session, requests } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return {
          result: textResult(
            JSON.stringify({
              jobs: [{ prompt_id: 'p-old-ok', status: 'completed', workflow_path: '/tmp/workflows/no-model.json' }],
            }),
          ),
        }
      }
      return {
        result: textResult(
          'comfy run --workflow /tmp/workflows/bad.json --wait failed [invalid_workflow]: bad json',
          true,
        ),
      }
    })

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/bad.json'))

    expect(requests.map((request) => request.params)).toEqual([
      { name: 'run_workflow', arguments: { workflow_path: '/tmp/workflows/bad.json' } },
      { name: 'job', arguments: { action: 'queue' } },
    ])
    expect(failure.message).toContain('bad json')
    expect(failure.message).toContain('no matching failed job')
  })

  test('reports a failing queue lookup without masking the original run_workflow error', async () => {
    const { session, requests } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return { result: textResult('comfy jobs ls failed [server_not_running]: ComfyUI not running', true) }
      }
      return {
        result: textResult('comfy run --workflow /tmp/workflows/taesd.json --wait failed [server_not_running]', true),
      }
    })

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/taesd.json'))

    expect(requests.length).toBe(2)
    expect(failure.message).toContain('failed [server_not_running]')
    expect(failure.message).toContain('ComfyUI not running')
  })

  test('skips the follow-up and says so on a transport-level failure with no prompt_id', async () => {
    const { session, requests } = scriptedSession(() => ({
      status: 500,
      result: undefined,
    }))
    const logs = async (): Promise<string> => 'comfy-mcp-shared-1 | proxy log line'

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/gone.json', { logs }))

    expect(requests.length).toBe(1)
    expect(failure.message).toContain('no prompt_id')
    expect(failure.message).toContain('MCP proxy logs:')
  })

  test('reports a failing job action error follow-up without masking the original failure', async () => {
    const { session } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return { result: textResult('comfy jobs status failed: no such job', true) }
      }
      return {
        result: textResult(
          "comfy-cli timed out after 25.0s: The run was submitted as prompt_id 'p-2'; node 3 failed",
          true,
        ),
      }
    })
    const logs = async (): Promise<string> => 'proxy log line'

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/no-model.json', { logs }))

    expect(failure.message).toContain('node 3 failed')
    expect(failure.message).toContain('comfy jobs status failed: no such job')
    expect(failure.message).toContain('proxy log line')
  })

  test('reports unreadable proxy logs without masking the original failure', async () => {
    const { session } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return { result: textResult('{"prompt_id":"p-3","status":"error","error":null}') }
      }
      return {
        result: textResult("comfy-cli timed out: prompt_id 'p-3' failed", true),
      }
    })
    const logs = async (): Promise<string> => {
      throw new Error('the stack is already gone')
    }

    const failure = await failureOf(runWorkflow(session, '/tmp/workflows/no-model.json', { logs }))

    expect(failure.message).toContain('the stack is already gone')
    expect(failure.message).toContain("prompt_id 'p-3' failed")
  })

  test('forwards requestTimeoutMs to the run and to the follow-up alike', async () => {
    const { session, timeoutTrace } = scriptedSession(({ params }) => {
      const name = isRecord(params) ? params.name : undefined
      if (name === 'job') {
        return { result: textResult('{"prompt_id":"p-4","status":"error","error":null}') }
      }
      return { result: textResult('{"status":"failed","prompt_id":"p-4"}', true) }
    })

    await failureOf(runWorkflow(session, '/tmp/workflows/no-model.json', { requestTimeoutMs: 45_000 }))

    expect(timeoutTrace).toEqual([45_000, 45_000])
  })

  test('passes timeout_seconds through when given and only workflow_path when not', async () => {
    const { session, requests } = scriptedSession(() => ({
      result: textResult('{"status":"completed","prompt_id":"p-5"}'),
    }))

    await runWorkflow(session, '/tmp/workflows/no-model.json', {
      workflowTimeoutSeconds: 25,
      requestTimeoutMs: 30_000,
    })
    expect(requests[0]?.params).toEqual({
      name: 'run_workflow',
      arguments: { workflow_path: '/tmp/workflows/no-model.json', timeout_seconds: 25 },
    })

    await runWorkflow(session, '/tmp/workflows/taesd.json')
    expect(requests[1]?.params).toEqual({
      name: 'run_workflow',
      arguments: { workflow_path: '/tmp/workflows/taesd.json' },
    })
  })
})

describe('promptIdOf', () => {
  test('finds the first non-empty prompt_id string across JSON payloads and plain-text comfy-mcp errors', () => {
    expect(
      promptIdOf(
        callOf({
          content: [
            { type: 'text', text: '{"out_dir":"/tmp/out","files":[{"url":"http://x"}],"prompt_id":"p-6"}' },
            { type: 'text', text: '{"prompt_id":"p-7"}' },
          ],
        }),
      ),
    ).toBe('p-6')
    expect(
      promptIdOf(
        callOf({
          content: [
            {
              type: 'text',
              text: "The run was already submitted as prompt_id 'a1b2c3d4-e5f6' and was NOT cancelled.",
            },
          ],
        }),
      ),
    ).toBe('a1b2c3d4-e5f6')
    expect(
      promptIdOf(
        callOf({
          content: [{ type: 'text', text: 'The run was submitted as prompt_id "p-quoted"; stream ended.' }],
        }),
      ),
    ).toBe('p-quoted')
    expect(
      promptIdOf(
        callOf({
          content: [{ type: 'text', text: "job(action='error') requires prompt_id, but none was given." }],
        }),
      ),
    ).toBeUndefined()
    expect(promptIdOf(callOf({ content: [{ type: 'text', text: '{"prompt_id":""}' }] }))).toBeUndefined()
    expect(promptIdOf(callOf(undefined))).toBeUndefined()
  })
})

describe('workflow fixtures', () => {
  // One node of an API-format workflow graph, by its node id.
  const nodeOf = (graph: Record<string, unknown>, id: string): Record<string, unknown> => {
    const node = graph[id]
    expect(isRecord(node)).toBe(true)
    if (!isRecord(node)) {
      throw new Error(`the workflow fixture has no API-format node ${id}`)
    }
    expect(typeof node.class_type).toBe('string')
    return node
  }

  const inputsOf = (graph: Record<string, unknown>, id: string): Record<string, unknown> => {
    const inputs = nodeOf(graph, id).inputs
    expect(isRecord(inputs)).toBe(true)
    if (!isRecord(inputs)) {
      throw new Error(`the workflow fixture node ${id} has no API-format inputs`)
    }
    return inputs
  }

  const fixtureGraph = async (path: string): Promise<Record<string, unknown>> => {
    const parsed: unknown = await Bun.file(path).json()
    expect(isRecord(parsed)).toBe(true)
    return parsed as Record<string, unknown>
  }

  test('the model-free fixture is an API-format graph of EmptyImage, ImageInvert, SaveImage', async () => {
    const graph = await fixtureGraph(noModelWorkflowPath)
    expect(nodeOf(graph, '1').class_type).toBe('EmptyImage')
    expect(nodeOf(graph, '2').class_type).toBe('ImageInvert')
    expect(nodeOf(graph, '3').class_type).toBe('SaveImage')
    expect(inputsOf(graph, '1')).toEqual({ width: 64, height: 64, batch_size: 1, color: 16777215 })
    expect(inputsOf(graph, '2')).toEqual({ image: ['1', 0] })
    expect(inputsOf(graph, '3')).toEqual({ images: ['2', 0], filename_prefix: 'no-model' })
  })

  test('the TAESD fixture is an API-format graph that loads vae_name taesd and round-trips it', async () => {
    const graph = await fixtureGraph(taesdWorkflowPath)
    expect(nodeOf(graph, '1').class_type).toBe('VAELoader')
    expect(nodeOf(graph, '2').class_type).toBe('EmptyImage')
    expect(nodeOf(graph, '3').class_type).toBe('VAEEncode')
    expect(nodeOf(graph, '4').class_type).toBe('VAEDecode')
    expect(nodeOf(graph, '5').class_type).toBe('SaveImage')
    expect(inputsOf(graph, '1')).toEqual({ vae_name: 'taesd' })
    expect(inputsOf(graph, '3')).toEqual({ pixels: ['2', 0], vae: ['1', 0] })
    expect(inputsOf(graph, '4')).toEqual({ samples: ['3', 0], vae: ['1', 0] })
    expect(inputsOf(graph, '5')).toEqual({ images: ['4', 0], filename_prefix: 'taesd' })
  })
})
