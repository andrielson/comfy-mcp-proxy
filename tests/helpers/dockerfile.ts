// The Dockerfile is the single source of truth for what the image contains.
// These readers turn its version pins, base image reference, environment
// defaults and OCI labels into the values the suites assert against, so no
// version is ever written a second time in a test.
import { dockerfilePath } from './repository.ts'

export interface VersionPin {
  // The build ARG name, e.g. UV_COMFY_MCP_VERSION.
  name: string
  // The exact pinned value, e.g. 0.11.0.
  value: string
  // 1-based line of the valued `ARG NAME=value` declaration.
  line: number
}

export interface BaseImageReference {
  // Repository of the base image, e.g. astral/uv.
  name: string
  // Tag as written, with the `${ARG}` references unresolved.
  tagTemplate: string
  // ARG names interpolated into the tag, in order of appearance.
  argumentNames: string[]
}

export interface NameValuePair {
  name: string
  value: string
}

export interface PinLabel {
  // Full OCI label key.
  key: string
  // Name of the build ARG the label value refers to.
  argumentName: string
}

const valuedArgPattern = /^(?:ARG|arg) (?<name>[A-Za-z_][A-Za-z0-9_]*_VERSION)=(?<value>\S+)$/gm

const fromPattern = /^(?:FROM|from) (?<name>[^\s:]+):(?<tag>\S+)$/m

const referencePattern = /\$\{(?<name>[A-Za-z_][A-Za-z0-9_]*)\}/g

const singleReferencePattern = /^\$\{(?<name>[A-Za-z_][A-Za-z0-9_]*)\}$/

// NAME=value pairs of an instruction body; the value is bare, in double or in
// single quotes.
const pairPattern = /(?<key>\S+?)=(?:"(?<double>[^"]*)"|'(?<single>[^']*)'|(?<bare>\S+))/g

const labelPrefix = 'io.github.andrielson.comfy-mcp-proxy.'

// Logical lines of a Dockerfile: a backslash at the end of a physical line
// continues the instruction on the next one.
const logicalLines = (dockerfile: string): string[] => {
  const lines: string[] = []
  let pending = ''
  for (const physical of dockerfile.split('\n')) {
    const trimmed = physical.trimEnd()
    pending += physical.trim()
    if (trimmed.endsWith('\\')) {
      pending = `${pending.slice(0, -1)} `
      continue
    }
    lines.push(pending)
    pending = ''
  }
  if (pending !== '') {
    lines.push(pending)
  }
  return lines
}

// The `NAME=value` pairs in the body of the logical lines that start with the
// given instruction.
const instructionPairs = (dockerfile: string, instruction: string): NameValuePair[] => {
  const startPattern = new RegExp(`^${instruction}\\s+`)
  const pairs: NameValuePair[] = []
  for (const line of logicalLines(dockerfile)) {
    if (!startPattern.test(line)) {
      continue
    }
    for (const pair of line.matchAll(pairPattern)) {
      const { key, double, single, bare } = pair.groups ?? {}
      const value = double ?? single ?? bare
      if (key !== undefined && value !== undefined) {
        pairs.push({ name: key, value })
      }
    }
  }
  return pairs
}

// Every `ARG *_VERSION=<value>` declaration, in file order. A bare
// redeclaration after FROM (needed to bring a pre-FROM ARG into scope) carries
// no value and is not a pin, so it does not match.
export const parseVersionPins = (dockerfile: string): VersionPin[] => {
  const pins: VersionPin[] = []
  for (const match of dockerfile.matchAll(valuedArgPattern)) {
    const { name, value } = match.groups ?? {}
    if (name === undefined || value === undefined) {
      continue
    }
    const line = dockerfile.slice(0, match.index).split('\n').length
    pins.push({ name, value, line })
  }
  return pins
}

// The single `FROM` of a single-stage Dockerfile.
export const parseBaseImage = (dockerfile: string): BaseImageReference => {
  const { name, tag } = dockerfile.match(fromPattern)?.groups ?? {}
  if (name === undefined || tag === undefined) {
    throw new Error('the Dockerfile has no FROM line with a tagged image reference')
  }
  const argumentNames = [...tag.matchAll(referencePattern)].map((reference) => reference.groups?.name ?? '')
  return { name, tagTemplate: tag, argumentNames }
}

// The `ENV NAME=value` pairs: the environment defaults the image ships.
export const parseEnvironmentDefaults = (dockerfile: string): NameValuePair[] => instructionPairs(dockerfile, 'ENV')

// The `io.github.andrielson.comfy-mcp-proxy.*` labels whose value is exactly
// one `${ARG}` reference — the version pins surfaced on the image.
export const parsePinLabels = (dockerfile: string): PinLabel[] =>
  instructionPairs(dockerfile, 'LABEL').flatMap((pair) => {
    if (!pair.name.startsWith(labelPrefix)) {
      return []
    }
    const argumentName = pair.value.match(singleReferencePattern)?.groups?.name
    return argumentName === undefined ? [] : [{ key: pair.name, argumentName }]
  })

export const readDockerfile = async (path: string = dockerfilePath): Promise<string> => await Bun.file(path).text()
