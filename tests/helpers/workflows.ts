// Workflow execution for the live Container suite: `run_workflow` calls that,
// on failure, follow up with the `job` MCP tool (action "error") and fold its
// verdict, the tool's error text and the MCP proxy logs into one failure
// message — so a broken workflow is diagnosed without a rerun by hand.
import { isRecord, valuesUnderKey } from './json.ts'
import { callTool, type McpSession, type ToolCall, toolResultText } from './mcp-client.ts'

export interface RunWorkflowOptions {
  // `run_workflow`'s own `timeout_seconds`. Keep it under the MCP request
  // timeout so a hung workflow answers at the tool level, where the
  // diagnostics below can still reach it.
  workflowTimeoutSeconds?: number
  // HTTP probe timeout for the MCP requests of the run and of the follow-up.
  requestTimeoutMs?: number
  // MCP proxy logs, for the failure message. A callback, so the logs are only
  // captured when something actually failed.
  logs?: () => Promise<string>
}

// Plain-text prompt_id references emitted by comfy-mcp's ComfyCliError prose
// (e.g. `prompt_id 'abc-123'` in timeout messages, or `prompt_id=abc-123` /
// `prompt_id: abc-123`). Requiring quotes or a key/value separator avoids
// matching prose like `requires prompt_id, but none was given`.
const prosePromptIdPattern = /\bprompt_id\b(?:\s*(?:=|:)\s*['"]?([A-Za-z0-9_-]+)['"]?|\s+['"]([A-Za-z0-9_-]+)['"])/

// The first non-empty `prompt_id` string in a tool call's JSON payloads, or
// embedded in plain-text error prose when the server raised ComfyCliError.
export const promptIdOf = (call: ToolCall): string | undefined => {
  const fromJson = valuesUnderKey(call.json, 'prompt_id').find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  if (fromJson !== undefined) {
    return fromJson
  }
  const match = prosePromptIdPattern.exec(toolResultText(call))
  return match?.[1] ?? match?.[2]
}

interface WorkflowFailureParts {
  header: string
  toolText: string
  jobDetails: string
  logs: string
}

const formatWorkflowFailure = (parts: WorkflowFailureParts): string =>
  [parts.header, `tool output:\n${parts.toolText}`, parts.jobDetails, `MCP proxy logs:\n${parts.logs}`].join('\n')

interface QueueJobRow {
  promptId: string
  status: string | undefined
  workflowPath: string | undefined
}

const queueJobRowsOf = (call: ToolCall): QueueJobRow[] => {
  const rows: QueueJobRow[] = []
  for (const jobs of valuesUnderKey(call.json, 'jobs')) {
    if (!Array.isArray(jobs)) {
      continue
    }
    for (const entry of jobs) {
      if (!isRecord(entry) || typeof entry.prompt_id !== 'string' || entry.prompt_id.length === 0) {
        continue
      }
      rows.push({
        promptId: entry.prompt_id,
        status: typeof entry.status === 'string' ? entry.status : undefined,
        workflowPath: typeof entry.workflow_path === 'string' ? entry.workflow_path : undefined,
      })
    }
  }
  return rows
}

const isErroredStatus = (status: string | undefined): boolean => status === 'error' || status === 'failed'

// Picks the failed job belonging to `workflowPath` from `job (action "queue")`
// (which comfy-cli orders with non-terminal jobs first and terminal jobs newest
// first). Prefers an errored row for the exact workflow, then the newest
// errored row (for server-history rows that lack `workflow_path`), then a
// non-completed row for the exact workflow — never an unrelated completed job.
const selectFailedPromptId = (rows: readonly QueueJobRow[], workflowPath: string): string | undefined =>
  rows.find((row) => isErroredStatus(row.status) && row.workflowPath === workflowPath)?.promptId ??
  rows.find((row) => isErroredStatus(row.status))?.promptId ??
  rows.find((row) => row.status !== 'completed' && row.workflowPath === workflowPath)?.promptId

type PromptIdResolution = { promptId: string } | { reason: string }

// comfy-mcp's `run_workflow(wait=True)` raises plain-text ComfyCliError on
// execution errors without naming `prompt_id`, while `job (action "error")`
// requires one. Fall back to `job (action "queue")` to locate the failed run's
// `prompt_id` when the failure itself carried none.
const resolveFailedPromptId = async (
  session: McpSession,
  workflowPath: string,
  failed: ToolCall,
  requestTimeoutMs?: number,
): Promise<PromptIdResolution> => {
  const direct = promptIdOf(failed)
  if (direct !== undefined) {
    return { promptId: direct }
  }
  if (failed.exchange.status !== 200) {
    return { reason: 'job (action "error") was not called: the failed run reported no prompt_id' }
  }
  try {
    const queue = await callTool(session, 'job', { action: 'queue' }, { timeoutMs: requestTimeoutMs })
    if (queue.exchange.status !== 200 || queue.isError) {
      return {
        reason: `job (action "error") could not resolve prompt_id via job (action "queue"):\n${toolResultText(queue)}`,
      }
    }
    const resolved = selectFailedPromptId(queueJobRowsOf(queue), workflowPath)
    if (resolved === undefined) {
      return {
        reason:
          'job (action "error") was not called: no prompt_id in tool output and no matching failed job in job (action "queue")',
      }
    }
    return { promptId: resolved }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return { reason: `job (action "error") could not resolve prompt_id via job (action "queue"): ${reason}` }
  }
}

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
// MCP tool (action "error") — reading `prompt_id` from JSON/prose or falling
// back to `job` (action "queue") — and always carries the tool's error text
// and the MCP proxy logs.
const diagnoseWorkflowFailure = async (
  session: McpSession,
  workflowPath: string,
  failed: ToolCall,
  logs?: () => Promise<string>,
  requestTimeoutMs?: number,
): Promise<Error> => {
  const resolution = await resolveFailedPromptId(session, workflowPath, failed, requestTimeoutMs)
  const jobDetails =
    'promptId' in resolution ? await errorVerdict(session, resolution.promptId, requestTimeoutMs) : resolution.reason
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
// disk, waiting for completion. A failed call — the upstream tools report
// tool-level failures as HTTP 200 with `isError: true` — is followed up with
// the `job` MCP tool (action "error") and turned into one diagnostic error
// instead of surfacing bare.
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
