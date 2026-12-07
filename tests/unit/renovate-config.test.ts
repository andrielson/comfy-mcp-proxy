// Unit suite for renovate.json: the guard that keeps its rules in step with
// what they must cover. A pin no rule extracts, a bump typed so that it
// never releases, an action pinned to a moving tag: each would fail silently
// in production, since the dependency dashboard is off.
import { describe, expect, test } from 'bun:test'

import { parseBaseImage, parseVersionPins, readDockerfile } from '../helpers/dockerfile.ts'
import {
  appliesTo,
  isRegexManager,
  type RegexManager,
  type RenovateConfig,
  resolveDependencies,
} from '../helpers/renovate-rules.ts'
import { renovateConfigPath, workflowPath } from '../helpers/repository.ts'

// The pins Renovate leaves alone on purpose and a human bumps by hand: the
// Python line of the base image tag. The dockerfile manager requires the rest
// of the tag to stay identical for an update to apply, so it can never
// propose this one.
const handManagedPins = ['UV_PYTHON_VERSION']

const dockerfilePath = 'src/Dockerfile'

const workflowFile = '.github/workflows/ci.yml'

const config: RenovateConfig = JSON.parse(await Bun.file(renovateConfigPath).text())
const dockerfile = await readDockerfile()
const workflow = await Bun.file(workflowPath).text()

const regexManagers = config.customManagers.filter(isRegexManager)

const rulesFor = (filePath: string, content: string): ReturnType<typeof resolveDependencies> =>
  regexManagers
    .filter((manager) => appliesTo(manager, filePath))
    .flatMap((manager) => resolveDependencies(manager, content))

const declaredNames = (rule: { matchDepNames?: string[] }): string[] => rule.matchDepNames ?? []

describe('Renovate rules cover the version pins', () => {
  const pins = parseVersionPins(dockerfile)
  const tagArguments = parseBaseImage(dockerfile).argumentNames
  const extracted = rulesFor(dockerfilePath, dockerfile)

  test('every pin of the Dockerfile is extracted by a rule, interpolated into the base image tag, or managed by hand', () => {
    const unreached = pins.filter(
      (pin) =>
        !tagArguments.includes(pin.name) &&
        !handManagedPins.includes(pin.name) &&
        !extracted.some(
          (dependency) => dependency.matchedText.includes(`ARG ${pin.name}=`) && dependency.currentValue === pin.value,
        ),
    )
    expect(unreached.map((pin) => pin.name)).toEqual([])
  })

  test('every regex rule aimed at the Dockerfile extracts exactly one of its pins', () => {
    const rules: RegexManager[] = regexManagers.filter((manager) => appliesTo(manager, dockerfilePath))
    expect(rules.length).toBeGreaterThan(0)
    const values = pins.map((pin) => pin.value)
    for (const rule of rules) {
      const [dependency, ...others] = resolveDependencies(rule, dockerfile)
      expect(others).toEqual([])
      expect(values.includes(dependency?.currentValue ?? '')).toBe(true)
    }
  })

  test('a bump of anything that enters the image is typed fix, so it publishes a patch release', () => {
    const imageDependencies = [parseBaseImage(dockerfile).name, ...extracted.map((dependency) => dependency.depName)]
    const typedFix = config.packageRules.filter((rule) => rule.semanticCommitType === 'fix').flatMap(declaredNames)
    expect([...typedFix].sort()).toEqual([...new Set(imageDependencies)].sort())
  })
})

describe('Renovate merges the way the repository does', () => {
  test("every automerge rule merges by squash, the repository's only merge method", () => {
    const automerging = config.packageRules.filter((rule) => rule.automerge === true)
    expect(automerging.length).toBeGreaterThan(0)
    for (const rule of automerging) {
      expect(rule.automergeStrategy).toBe('squash')
      expect(rule.platformAutomerge).toBe(false)
    }
  })
})

describe('Renovate rules cover the tooling pinned in the workflow', () => {
  const extracted = rulesFor(workflowFile, workflow)

  test('every version literal outside a comment is extracted by a rule', () => {
    const literals = [...workflow.matchAll(/v?\d+\.\d+\.\d+/g)].filter((literal) => {
      const lineStart = workflow.lastIndexOf('\n', literal.index) + 1
      const before = workflow.slice(lineStart, literal.index)
      return !before.includes('#')
    })
    expect(literals.length).toBeGreaterThan(0)
    const uncovered = literals.filter(
      (literal) => !extracted.some((dependency) => dependency.matchedText.includes(literal[0])),
    )
    expect(uncovered.map((literal) => literal[0])).toEqual([])
  })

  test('a bump of that tooling is merged by hand, since it never runs on a pull request', () => {
    const mergedByHand = config.packageRules.filter((rule) => rule.automerge === false).flatMap(declaredNames)
    for (const dependency of extracted) {
      expect(mergedByHand).toContain(dependency.depName)
    }
  })

  test('every GitHub Action is pinned by commit SHA, with its version in a comment', () => {
    const pinned = [...workflow.matchAll(/^\s*uses: (?<reference>\S+) # (?<version>v\d+\.\d+\.\d+)$/gm)]
    const uses = [...workflow.matchAll(/^\s*uses: /gm)]
    expect(uses.length).toBeGreaterThan(0)
    expect(pinned.length).toBe(uses.length)
    for (const use of pinned) {
      expect(use.groups?.reference).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
    }
  })
})
