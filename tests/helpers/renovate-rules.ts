// A reading of the Renovate regex custom managers and packageRules, enough for
// the suites to prove that every version pin in the repository is reached by a
// rule and receives the expected grouping, commit type, and automerge policy.
import { isRecord } from './json.ts'

export interface RegexManager {
  description: string
  managerFilePatterns: string[]
  matchStrings: string[]
  datasourceTemplate: string
  depNameTemplate: string
}

export interface ResolvedDependency {
  description: string
  depName: string
  datasource: string
  currentValue: string
  // The text the matchString matched.
  matchedText: string
}

export interface PackageRule {
  description: string
  matchDepNames?: string[]
  matchPackageNames?: string[]
  matchDepTypes?: string[]
  matchUpdateTypes?: string[]
  groupName?: string
  automerge?: boolean
  platformAutomerge?: boolean
  automergeStrategy?: string
  semanticCommitType?: string
}

export interface DependencyUpdate {
  depName: string
  packageName?: string
  depType?: string
  updateType: string
}

export interface EffectivePackageRule {
  groupName?: string
  automerge?: boolean
  platformAutomerge?: boolean
  automergeStrategy?: string
  semanticCommitType?: string
}

export interface RenovateConfig {
  extends: string[]
  // Each entry is validated by isRegexManager before the suites read it.
  customManagers: unknown[]
  packageRules: PackageRule[]
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

export const isRegexManager = (value: unknown): value is RegexManager =>
  isRecord(value) &&
  value.customType === 'regex' &&
  isStringArray(value.managerFilePatterns) &&
  isStringArray(value.matchStrings) &&
  typeof value.datasourceTemplate === 'string' &&
  typeof value.depNameTemplate === 'string' &&
  typeof value.description === 'string'

// Renovate writes a file pattern as a regex between slashes, `/^\.github\/…/`.
const filePatternBody = (pattern: string): string =>
  pattern.length > 1 && pattern.startsWith('/') && pattern.endsWith('/') ? pattern.slice(1, -1) : pattern

export const appliesTo = (manager: RegexManager, filePath: string): boolean =>
  manager.managerFilePatterns.some((pattern) => new RegExp(filePatternBody(pattern)).test(filePath))

const templatePattern = /\{\{\{(?<name>\w+)\}\}\}/g

// Renovate templates: `{{{name}}}` inserts a named capture group of the match.
const resolveTemplate = (template: string, groups: Record<string, string | undefined>): string =>
  [...template.matchAll(templatePattern)].reduce(
    (resolved, match) => resolved.replace(match[0], groups[match.groups?.name ?? ''] ?? ''),
    template,
  )

// The dependencies a rule extracts from `content`: one per match of each of
// its matchStrings, with the templates resolved. Renovate applies a
// matchString per file, so every match counts.
export const resolveDependencies = (manager: RegexManager, content: string): ResolvedDependency[] => {
  const dependencies: ResolvedDependency[] = []
  for (const [index, pattern] of manager.matchStrings.entries()) {
    for (const match of content.matchAll(new RegExp(pattern, 'g'))) {
      const groups = { ...match.groups }
      const currentValue = groups.currentValue
      if (currentValue === undefined) {
        throw new Error(`matchString ${index} of "${manager.description}" captured no currentValue`)
      }
      dependencies.push({
        description: manager.description,
        depName: resolveTemplate(manager.depNameTemplate, groups),
        datasource: resolveTemplate(manager.datasourceTemplate, groups),
        currentValue,
        matchedText: match[0],
      })
    }
  }
  return dependencies
}

const matchesPattern = (pattern: string, value: string): boolean =>
  pattern.length > 1 && pattern.startsWith('/') && pattern.endsWith('/')
    ? new RegExp(pattern.slice(1, -1)).test(value)
    : pattern === value

// Renovate evaluates pattern lists (matchDepNames, matchPackageNames) with
// OR across positive patterns and AND-NOT across negated `!` patterns; a list
// containing only negations matches everything except the excluded entries.
const matchesPatternList = (patterns: readonly string[], value: string): boolean => {
  const positives: string[] = []
  for (const entry of patterns) {
    if (entry.startsWith('!')) {
      if (matchesPattern(entry.slice(1), value)) {
        return false
      }
      continue
    }
    positives.push(entry)
  }
  return positives.length === 0 || positives.some((pattern) => matchesPattern(pattern, value))
}

const matchesPackageRule = (rule: PackageRule, update: DependencyUpdate): boolean => {
  if (rule.matchDepNames !== undefined && !matchesPatternList(rule.matchDepNames, update.depName)) {
    return false
  }
  if (
    rule.matchPackageNames !== undefined &&
    !matchesPatternList(rule.matchPackageNames, update.packageName ?? update.depName)
  ) {
    return false
  }
  if (
    rule.matchDepTypes !== undefined &&
    (update.depType === undefined || !rule.matchDepTypes.includes(update.depType))
  ) {
    return false
  }
  if (rule.matchUpdateTypes !== undefined && !rule.matchUpdateTypes.includes(update.updateType)) {
    return false
  }
  return true
}

// Effective configuration a dependency update receives after Renovate evaluates
// packageRules in array order, with later matching rules overriding earlier ones.
export const resolvePackageRules = (rules: readonly PackageRule[], update: DependencyUpdate): EffectivePackageRule => {
  const effective: EffectivePackageRule = {}
  for (const rule of rules) {
    if (!matchesPackageRule(rule, update)) {
      continue
    }
    if (rule.groupName !== undefined) {
      effective.groupName = rule.groupName
    }
    if (rule.automerge !== undefined) {
      effective.automerge = rule.automerge
    }
    if (rule.platformAutomerge !== undefined) {
      effective.platformAutomerge = rule.platformAutomerge
    }
    if (rule.automergeStrategy !== undefined) {
      effective.automergeStrategy = rule.automergeStrategy
    }
    if (rule.semanticCommitType !== undefined) {
      effective.semanticCommitType = rule.semanticCommitType
    }
  }
  return effective
}
