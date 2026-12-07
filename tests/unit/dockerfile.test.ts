// Unit suite for the Dockerfile readers: the suite's whole idea is that the
// Dockerfile is the only place a version is written, so the readers must see
// exactly the pins, labels and environment defaults that are there — no bare
// redeclaration, no literal label, no other instruction.
import { describe, expect, test } from 'bun:test'

import {
  parseBaseImage,
  parseEnvironmentDefaults,
  parsePinLabels,
  parseVersionPins,
  readDockerfile,
} from '../helpers/dockerfile.ts'

const labelPrefix = 'io.github.andrielson.comfy-mcp-proxy.'

// biome-ignore lint/suspicious/noTemplateCurlyInString: a Dockerfile `${ARG}` reference kept as text on purpose, which is exactly what the readers under test must tell apart from real values
const sampleTag = '${TOOL_A_VERSION}-py${PYTHON_VERSION}'

const sample = [
  '# syntax=docker/dockerfile:1',
  'ARG TOOL_A_VERSION=1.2.3',
  'ARG PYTHON_VERSION=3.15',
  'ARG NOT_A_PIN=ignored',
  '',
  `FROM example/base:${sampleTag}`,
  '',
  '# ARGs declared before FROM are out of scope inside the stage',
  'ARG TOOL_A_VERSION',
  'ARG PYTHON_VERSION',
  '',
  `LABEL ${labelPrefix}tool-a-version="\${TOOL_A_VERSION}" \\`,
  `  ${labelPrefix}python-version="\${PYTHON_VERSION}" \\`,
  '  org.opencontainers.image.title="a literal, not a pin"',
  '',
  'ENV FIRST="one" \\',
  '  SECOND=two \\',
  "  THIRD='three'",
  '',
].join('\n')

describe('parseVersionPins', () => {
  test('returns every valued ARG whose name ends in _VERSION, with its line', () => {
    expect(parseVersionPins(sample)).toEqual([
      { name: 'TOOL_A_VERSION', value: '1.2.3', line: 2 },
      { name: 'PYTHON_VERSION', value: '3.15', line: 3 },
    ])
  })

  test('ignores an ARG that is not a version and a bare redeclaration', () => {
    const names = parseVersionPins(sample).map((pin) => pin.name)
    expect(names).not.toContain('NOT_A_PIN')
    expect(names).toEqual(['TOOL_A_VERSION', 'PYTHON_VERSION'])
  })

  test('a first-line pin is on line 1', () => {
    expect(parseVersionPins('ARG A_VERSION=0.0.1\n')).toEqual([{ name: 'A_VERSION', value: '0.0.1', line: 1 }])
  })
})

describe('parseBaseImage', () => {
  test('returns the repository, the tag as written and the ARGs interpolated into it', () => {
    expect(parseBaseImage(sample)).toEqual({
      name: 'example/base',
      tagTemplate: sampleTag,
      argumentNames: ['TOOL_A_VERSION', 'PYTHON_VERSION'],
    })
  })

  test('fails on a FROM without a tagged reference', () => {
    expect(() => parseBaseImage('FROM scratch\n')).toThrow('FROM line')
  })
})

describe('parsePinLabels', () => {
  test('returns the labels whose value is exactly one ARG reference, across continuation lines', () => {
    expect(parsePinLabels(sample)).toEqual([
      { key: `${labelPrefix}tool-a-version`, argumentName: 'TOOL_A_VERSION' },
      { key: `${labelPrefix}python-version`, argumentName: 'PYTHON_VERSION' },
    ])
  })
})

describe('parseEnvironmentDefaults', () => {
  test('returns every ENV pair, whichever quotes the value carries', () => {
    expect(parseEnvironmentDefaults(sample)).toEqual([
      { name: 'FIRST', value: 'one' },
      { name: 'SECOND', value: 'two' },
      { name: 'THIRD', value: 'three' },
    ])
  })
})

describe('the repository Dockerfile', () => {
  const dockerfile = readDockerfile()

  test('declares each version pin exactly once', async () => {
    const names = parseVersionPins(await dockerfile).map((pin) => pin.name)
    expect(new Set(names).size).toBe(names.length)
  })

  test('reaches the image with every pin: through the base image tag or through a label', async () => {
    const content = await dockerfile
    const reached = [
      ...parseBaseImage(content).argumentNames,
      ...parsePinLabels(content).map((label) => label.argumentName),
    ]
    for (const pin of parseVersionPins(content)) {
      expect(reached).toContain(pin.name)
    }
  })
})
