// Workflow execution for the live Container suite: `run_workflow` calls that,
// on failure, follow up with the `job` MCP tool (action "error") and fold its
// verdict, the tool's error text and the MCP proxy logs into one failure
// message — so a broken workflow is diagnosed without a rerun by hand.
import { isRecord, valuesUnderKey } from './json.ts'
import { callTool, type McpSession, type ToolCall, toolResultText } from './mcp-client.ts'

export interface RunWorkflowOptions {
  // `run_workflow`'s own wait switch; omitted leaves the tool's default (true).
  wait?: boolean
  // `run_workflow`'s own `timeout_seconds`, used only when waiting. Keep it
  // under the MCP request timeout so a hung workflow answers at the tool
  // level, where the diagnostics below can still reach it.
  workflowTimeoutSeconds?: number
  // HTTP probe timeout for the MCP requests of the run and of the follow-up.
  requestTimeoutMs?: number
  // MCP proxy logs, for the failure message. A callback, so the logs are only
  // captured when something actually failed.
  logs?: () => Promise<string>
}

// The first non-empty `prompt_id` string anywhere in a tool call's JSON
// payloads, wherever the server happened to put it.
export const promptIdOf = (call: ToolCall): string | undefined =>
  valuesUnderKey(call.json, 'prompt_id').find((value): value is string => typeof value === 'string' && value.length > 0)

interface WorkflowFailureParts {
  header: string
  toolText: string
  jobDetails: string
  logs: string
}

const formatWorkflowFailure = (parts: WorkflowFailureParts): string =>
  [parts.header, `tool output:\n${parts.toolText}`, parts.jobDetails, `MCP proxy logs:\n${parts.logs}`].join('\n')

// The `job` (action "error") verdict for one prompt, as diagnostics text. The
// upstream tool answers a healthy job with `error: null`, which is why the
// follow-up is worth making even for an opaque failure.
const errorVerdict = async (session: McpSession, promptId: string, requestTimeoutMs?: number): Promise<string> => {
  try {
    const call = await callTool(
      session,
      'job',
      { action: 'error', prompt_id: promptId },
      { timeoutMs: requestTimeoutMs },
    )
    const text = toolResultText(call)
    const failed = call.exchange.status !== 200 || call.isError
    return failed
      ? `job (action "error") for prompt ${promptId} failed:\n${text}`
      : `job (action "error") for prompt ${promptId}:\n${text}`
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return `job (action "error") for prompt ${promptId} could not be completed: ${reason}`
  }
}

// Best-effort proxy log capture: unreadable logs are noted, never allowed to
// mask the workflow failure the message is about.
const captureLogs = async (logs?: () => Promise<string>): Promise<string> => {
  if (logs === undefined) {
    return '(no MCP proxy log source was given)'
  }
  try {
    const captured = await logs()
    return captured.length > 0 ? captured : '(the MCP proxy produced no logs)'
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return `(the MCP proxy logs could not be read: ${reason})`
  }
}

// The error to throw for a failed `run_workflow`: follows up with the `job`
// MCP tool (action "error") when the run reported a `prompt_id`, and always
// carries the tool's error text and the MCP proxy logs.
const diagnoseWorkflowFailure = async (
  session: McpSession,
  workflowPath: string,
  failed: ToolCall,
  logs?: () => Promise<string>,
  requestTimeoutMs?: number,
): Promise<Error> => {
  const promptId = promptIdOf(failed)
  const jobDetails =
    promptId === undefined
      ? 'job (action "error") was not called: the failed run reported no prompt_id'
      : await errorVerdict(session, promptId, requestTimeoutMs)
  return new Error(
    formatWorkflowFailure({
      header: `MCP tool run_workflow failed (HTTP ${failed.exchange.status}, isError=${failed.isError}) for workflow ${workflowPath}`,
      toolText: toolResultText(failed),
      jobDetails,
      logs: await captureLogs(logs),
    }),
  )
}

// `run_workflow` for one API-format workflow JSON on the Image container's
// disk, waiting for completion by default. A failed call — the upstream tools
// report tool-level failures as HTTP 200 with `isError: true` — is followed up
// with the `job` MCP tool (action "error") and turned into one diagnostic
// error instead of surfacing bare.
export const runWorkflow = async (
  session: McpSession,
  workflowPath: string,
  options: RunWorkflowOptions = {},
): Promise<ToolCall> => {
  const call = await callTool(
    session,
    'run_workflow',
    {
      workflow_path: workflowPath,
      ...(options.wait === undefined ? {} : { wait: options.wait }),
      ...(options.workflowTimeoutSeconds === undefined ? {} : { timeout_seconds: options.workflowTimeoutSeconds }),
    },
    { timeoutMs: options.requestTimeoutMs },
  )
  if (call.exchange.status === 200 && !call.isError) {
    return call
  }
  throw await diagnoseWorkflowFailure(session, workflowPath, call, options.logs, options.requestTimeoutMs)
}

// True when a record is one of `run_workflow`'s completion payloads.
export const isWorkflowRunPayload = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && typeof value.status === 'string'
