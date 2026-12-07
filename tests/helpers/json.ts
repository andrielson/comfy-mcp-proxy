// Small JSON helpers shared by the suites.
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

// The parsed value when `text` is JSON, otherwise nothing.
export const parseJson = (text: string): unknown[] => {
  try {
    return [JSON.parse(text)]
  } catch {
    return []
  }
}

// Every value stored under `key`, at any depth of a parsed JSON value.
export const valuesUnderKey = (value: unknown, key: string, found: unknown[] = []): unknown[] => {
  if (Array.isArray(value)) {
    for (const item of value) {
      valuesUnderKey(item, key, found)
    }
    return found
  }
  if (isRecord(value)) {
    for (const [name, inner] of Object.entries(value)) {
      if (name === key) {
        found.push(inner)
      }
      valuesUnderKey(inner, key, found)
    }
  }
  return found
}
