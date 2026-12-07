// Unit suite for the JSON helpers the suites lean on.
import { describe, expect, test } from 'bun:test'

import { isRecord, parseJson, valuesUnderKey } from '../helpers/json.ts'

describe('isRecord', () => {
  test('accepts a plain object and rejects arrays, null and primitives', () => {
    expect(isRecord({})).toBe(true)
    for (const value of [[], null, undefined, 'text', 1]) {
      expect(isRecord(value)).toBe(false)
    }
  })
})

describe('parseJson', () => {
  test('returns the parsed value, or nothing when the text is not JSON', () => {
    expect(parseJson('{"a":1}')).toEqual([{ a: 1 }])
    expect(parseJson('not json')).toEqual([])
  })
})

describe('valuesUnderKey', () => {
  const value = {
    envelope: { comfy_cli_version: '1.2.3', nested: [{ comfy_cli_version: '1.2.3' }] },
    list: ['text', { other: true }],
  }

  test('collects every value stored under the key, at any depth, in document order', () => {
    expect(valuesUnderKey(value, 'comfy_cli_version')).toEqual(['1.2.3', '1.2.3'])
  })

  test('collects nothing when the key is absent', () => {
    expect(valuesUnderKey(value, 'absent')).toEqual([])
  })
})
