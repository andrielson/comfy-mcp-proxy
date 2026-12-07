// Repeats an attempt until it yields a value, for the operations that have no
// completion signal of their own (a server that takes a moment to listen).
export interface PollOptions {
  timeoutMs: number
  // Delay between attempts; 500 ms when unset.
  intervalMs?: number
  // Start of the error thrown when the deadline passes.
  message?: string
}

// Runs `attempt` until it returns something other than `undefined`. An
// attempt that throws counts as "not yet": the deadline, not the first error,
// decides the outcome.
export const pollUntil = async <T>(attempt: () => Promise<T | undefined>, options: PollOptions): Promise<T> => {
  const deadline = Date.now() + options.timeoutMs
  for (;;) {
    try {
      const value = await attempt()
      if (value !== undefined) {
        return value
      }
    } catch {
      // Not ready yet.
    }
    if (Date.now() >= deadline) {
      throw new Error(options.message ?? `not ready within ${options.timeoutMs} ms`)
    }
    await Bun.sleep(options.intervalMs ?? 500)
  }
}
