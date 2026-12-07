// Unit suite for the polling helper: the deadline, not the first error,
// decides the outcome.
import { describe, expect, test } from 'bun:test'

import { pollUntil } from '../helpers/poll-until.ts'

const options = { timeoutMs: 200, intervalMs: 5 }

describe('pollUntil', () => {
  test('returns as soon as the attempt yields a value', async () => {
    let attempts = 0
    const value = await pollUntil(async () => {
      attempts += 1
      return attempts < 3 ? undefined : 'ready'
    }, options)
    expect(value).toBe('ready')
    expect(attempts).toBe(3)
  })

  test('keeps going through an attempt that throws', async () => {
    let attempts = 0
    const value = await pollUntil(async () => {
      attempts += 1
      if (attempts === 1) {
        throw new Error('not listening yet')
      }
      return 'recovered'
    }, options)
    expect(value).toBe('recovered')
  })

  test('fails with the given message once the deadline passes', async () => {
    let attempts = 0
    const failing = pollUntil(
      async () => {
        attempts += 1
        return undefined
      },
      { ...options, message: 'never became ready' },
    )
    await expect(failing).rejects.toThrow('never became ready')
    expect(attempts).toBeGreaterThan(1)
  })
})
