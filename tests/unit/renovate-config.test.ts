// Unit suite for renovate.json: the guard that keeps its rules in step with
// what they must cover. A pin no rule extracts, a bump typed so that it
// never releases, an action pinned to a moving tag: each would fail silently
// in production, since the dependency dashboard is off.
import { describe, expect, test } from 'bun:test'

import { relative } from 'node:path'

import { parseBaseImage, parseVersionPins, readDockerfile } from '../helpers/dockerfile.ts'
import {
  appliesTo,
  isPathIgnored,
  isRegexManager,
  type RegexManager,
  type RenovateConfig,
  resolveDependencies,
  resolvePackageRules,
} from '../helpers/renovate-rules.ts'
import {
  comfyuiDockerfilePath,
  dockerfilePath,
  fileServerDockerfilePath,
  renovateConfigPath,
  repositoryRoot,
  workflowPath,
} from '../helpers/repository.ts'

// The pins Renovate leaves alone on purpose and a human bumps by hand: the
// Python line of the base image tag (both in the Image's Dockerfile and in the
// test-only ComfyUI Dockerfile). The dockerfile manager requires the rest of
// the tag to stay identical for an update to apply, so it can never propose
// this one.
const handManagedPins = ['UV_PYTHON_VERSION']

// Default file pattern of Renovate's built-in dockerfile manager
// (lib/modules/manager/dockerfile/index.ts): every Dockerfile whose Base image
// relies on that manager must match it.
const builtInDockerfileManagerPattern = /(^|\/)([Dd]ocker|[Cc]ontainer)file[^/]*$/

const toRepoPath = (absolutePath: string): string => relative(repositoryRoot, absolutePath).replaceAll('\\', '/')

const workflowFile = toRepoPath(workflowPath)

interface TrackedDockerfile {
  relativePath: string
  role: 'image' | 'test-only'
  expectsRegexRules: boolean
  content: string
}

const config: RenovateConfig = JSON.parse(await Bun.file(renovateConfigPath).text())
const imageDockerfile: TrackedDockerfile = {
  relativePath: toRepoPath(dockerfilePath),
  role: 'image',
  expectsRegexRules: true,
  content: await readDockerfile(dockerfilePath),
}
const comfyuiDockerfile: TrackedDockerfile = {
  relativePath: toRepoPath(comfyuiDockerfilePath),
  role: 'test-only',
  expectsRegexRules: true,
  content: await readDockerfile(comfyuiDockerfilePath),
}
const fileServerDockerfile: TrackedDockerfile = {
  relativePath: toRepoPath(fileServerDockerfilePath),
  role: 'test-only',
  expectsRegexRules: false,
  content: await readDockerfile(fileServerDockerfilePath),
}
const dockerfiles: TrackedDockerfile[] = [imageDockerfile, comfyuiDockerfile, fileServerDockerfile]
const testOnlyDockerfiles = dockerfiles.filter((file) => file.role === 'test-only')
const workflow = await Bun.file(workflowPath).text()

const updateTypes = ['major', 'minor', 'patch'] as const

const dependenciesOf = (file: TrackedDockerfile): string[] => [
  parseBaseImage(file.content).name,
  ...rulesFor(file.relativePath, file.content).map((dependency) => dependency.depName),
]

const regexManagers = config.customManagers.filter(isRegexManager)

const rulesFor = (filePath: string, content: string): ReturnType<typeof resolveDependencies> =>
  regexManagers
    .filter((manager) => appliesTo(manager, filePath))
    .flatMap((manager) => resolveDependencies(manager, content))

const declaredNames = (rule: { matchDepNames?: string[]; matchPackageNames?: string[] }): string[] => [
  ...(rule.matchDepNames ?? []),
  ...(rule.matchPackageNames ?? []),
]

describe('Renovate rules cover the version pins', () => {
  test('every custom manager in renovate.json is a well-formed regex manager', () => {
    expect(regexManagers).toHaveLength(config.customManagers.length)
  })

  test("every tracked Dockerfile matches Renovate's built-in dockerfile manager pattern", () => {
    for (const file of dockerfiles) {
      expect(file.relativePath).toMatch(builtInDockerfileManagerPattern)
    }
  })

  test('none of the tracked Dockerfiles or workflow files are excluded by Renovate ignorePaths, while node_modules stays ignored', () => {
    for (const file of dockerfiles) {
      expect(isPathIgnored(config, file.relativePath)).toBe(false)
    }
    expect(isPathIgnored(config, workflowFile)).toBe(false)
    expect(isPathIgnored(config, 'package.json')).toBe(false)
    expect(isPathIgnored(config, 'biome.json')).toBe(false)
    expect(isPathIgnored(config, 'node_modules/example/package.json')).toBe(true)
  })

  for (const file of dockerfiles) {
    describe(file.relativePath, () => {
      const pins = parseVersionPins(file.content)
      const tagArguments = parseBaseImage(file.content).argumentNames
      const extracted = rulesFor(file.relativePath, file.content)

      test('every pin is extracted by a rule, interpolated into the base image tag, or managed by hand', () => {
        const unreached = pins.filter(
          (pin) =>
            !tagArguments.includes(pin.name) &&
            !handManagedPins.includes(pin.name) &&
            !extracted.some(
              (dependency) =>
                dependency.matchedText.includes(`ARG ${pin.name}=`) && dependency.currentValue === pin.value,
            ),
        )
        expect(unreached.map((pin) => pin.name)).toEqual([])
      })

      test('every regex rule aimed at this Dockerfile extracts exactly one of its pins', () => {
        const rules: RegexManager[] = regexManagers.filter((manager) => appliesTo(manager, file.relativePath))
        if (file.expectsRegexRules) {
          expect(rules.length).toBeGreaterThan(0)
        } else {
          expect(rules).toEqual([])
        }
        for (const rule of rules) {
          const [dependency, ...others] = resolveDependencies(rule, file.content)
          expect(others).toEqual([])
          expect(
            pins.some(
              (pin) =>
                dependency?.matchedText.includes(`ARG ${pin.name}=`) === true && dependency.currentValue === pin.value,
            ),
          ).toBe(true)
        }
      })
    })
  }

  test('Image Dockerfile regex rules do not match the test-only Dockerfiles, and no regex rule targets two Dockerfiles', () => {
    const imageRules = regexManagers.filter((manager) => appliesTo(manager, imageDockerfile.relativePath))
    expect(imageRules.length).toBeGreaterThan(0)
    for (const rule of imageRules) {
      for (const testDockerfile of testOnlyDockerfiles) {
        expect(appliesTo(rule, testDockerfile.relativePath)).toBe(false)
      }
    }

    for (const rule of regexManagers) {
      const matchedDockerfiles = dockerfiles.filter((file) => appliesTo(rule, file.relativePath))
      expect(matchedDockerfiles.length).toBeLessThanOrEqual(1)
    }
  })

  test('the test-only ComfyUI Dockerfile extracts COMFYUI_VERSION against Comfy-Org/ComfyUI via github-tags', () => {
    const comfyuiPin = parseVersionPins(comfyuiDockerfile.content).find((pin) => pin.name === 'COMFYUI_VERSION')
    expect(comfyuiPin).toBeDefined()
    const extracted = rulesFor(comfyuiDockerfile.relativePath, comfyuiDockerfile.content)
    expect(extracted).toHaveLength(1)
    expect(extracted[0]).toMatchObject({
      depName: 'Comfy-Org/ComfyUI',
      datasource: 'github-tags',
      currentValue: comfyuiPin?.value,
    })
  })

  test('a bump of anything that enters the image is typed fix, and test-only dependencies never are', () => {
    const imageDependencies = new Set(dependenciesOf(imageDockerfile))
    const typedFix = config.packageRules.filter((rule) => rule.semanticCommitType === 'fix').flatMap(declaredNames)
    expect([...typedFix].sort()).toEqual([...imageDependencies].sort())

    // The test-only ComfyUI Dockerfile shares the Image's astral/uv Base image
    // so one release-triggering fix PR updates both together.
    const comfyuiBaseImage = parseBaseImage(comfyuiDockerfile.content).name
    expect(comfyuiBaseImage).toBe(parseBaseImage(imageDockerfile.content).name)
    for (const updateType of updateTypes) {
      const effective = resolvePackageRules(config.packageRules, { depName: comfyuiBaseImage, updateType })
      expect(effective.semanticCommitType).toBe('fix')
      expect(effective.groupName).toBeUndefined()
    }

    // Dependencies that appear only in test-only Dockerfiles (Comfy-Org/ComfyUI,
    // nginx) must stay out of fix typing so test-only bumps never publish a release.
    const testOnlyDependencies = [
      ...new Set(testOnlyDockerfiles.flatMap(dependenciesOf).filter((name) => !imageDependencies.has(name))),
    ]
    expect(testOnlyDependencies.sort()).toEqual(['Comfy-Org/ComfyUI', 'nginx'])
    for (const depName of testOnlyDependencies) {
      expect(typedFix).not.toContain(depName)
      for (const updateType of updateTypes) {
        const effective = resolvePackageRules(config.packageRules, { depName, updateType })
        expect(effective.semanticCommitType).not.toBe('fix')
      }
    }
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

  test('Comfy-Org/ComfyUI travels in a PR of its own and automerges by squash across all update types', () => {
    for (const updateType of [...updateTypes, 'digest', 'pin']) {
      const effective = resolvePackageRules(config.packageRules, { depName: 'Comfy-Org/ComfyUI', updateType })
      expect(effective.groupName).toBeUndefined()
      expect(effective.automerge).toBe(true)
      expect(effective.platformAutomerge).toBe(false)
      expect(effective.automergeStrategy).toBe('squash')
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
