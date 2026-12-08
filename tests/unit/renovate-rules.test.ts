// Unit suite for the Renovate rule evaluator: verifies that the helper applies
// Renovate's packageRules matching and array-order override semantics faithfully
// before the config guard relies on it.
import { describe, expect, test } from 'bun:test'

import { type PackageRule, resolvePackageRules } from '../helpers/renovate-rules.ts'

describe('resolvePackageRules', () => {
  test('matches any non-excluded dependency when matchDepNames lists only negations', () => {
    const rules: PackageRule[] = [
      {
        description: 'group non-major updates except excluded deps',
        matchUpdateTypes: ['minor', 'patch'],
        matchDepNames: ['!astral/uv', '!Comfy-Org/ComfyUI'],
        groupName: 'all non-major dependencies',
      },
    ]

    expect(resolvePackageRules(rules, { depName: 'nginx', updateType: 'minor' }).groupName).toBe(
      'all non-major dependencies',
    )
    expect(resolvePackageRules(rules, { depName: 'Comfy-Org/ComfyUI', updateType: 'minor' }).groupName).toBeUndefined()
    expect(resolvePackageRules(rules, { depName: 'nginx', updateType: 'major' }).groupName).toBeUndefined()
  })

  test('applies positive and negated patterns together, including regex entries', () => {
    const rules: PackageRule[] = [
      {
        description: 'match comfy-* except comfy-experimental',
        matchDepNames: ['/^comfy-/', '!comfy-experimental', '!/^comfy-beta/'],
        semanticCommitType: 'fix',
      },
    ]

    expect(resolvePackageRules(rules, { depName: 'comfy-cli', updateType: 'patch' }).semanticCommitType).toBe('fix')
    expect(
      resolvePackageRules(rules, { depName: 'comfy-experimental', updateType: 'patch' }).semanticCommitType,
    ).toBeUndefined()
    expect(
      resolvePackageRules(rules, { depName: 'comfy-beta-1', updateType: 'patch' }).semanticCommitType,
    ).toBeUndefined()
    expect(resolvePackageRules(rules, { depName: 'nginx', updateType: 'patch' }).semanticCommitType).toBeUndefined()
  })

  test('matches every update type when matchUpdateTypes is omitted, and lets later rules override earlier ones', () => {
    const rules: PackageRule[] = [
      {
        description: 'automerge non-major updates',
        matchUpdateTypes: ['minor', 'patch'],
        automerge: true,
        platformAutomerge: false,
        automergeStrategy: 'squash',
      },
      {
        description: 'automerge ComfyUI across every update type',
        matchDepNames: ['Comfy-Org/ComfyUI'],
        automerge: true,
        platformAutomerge: false,
        automergeStrategy: 'squash',
      },
      {
        description: 'keep workflow tools manual',
        matchDepNames: ['koalaman/shellcheck'],
        automerge: false,
      },
    ]

    expect(resolvePackageRules(rules, { depName: 'Comfy-Org/ComfyUI', updateType: 'major' })).toEqual({
      automerge: true,
      platformAutomerge: false,
      automergeStrategy: 'squash',
    })
    expect(resolvePackageRules(rules, { depName: 'nginx', updateType: 'major' })).toEqual({})
    expect(resolvePackageRules(rules, { depName: 'koalaman/shellcheck', updateType: 'patch' }).automerge).toBe(false)
  })

  test('requires a matching depType when matchDepTypes is specified and falls back to depName for matchPackageNames', () => {
    const rules: PackageRule[] = [
      {
        description: 'action digests',
        matchDepTypes: ['action'],
        matchUpdateTypes: ['digest'],
        groupName: 'github action digests',
      },
      {
        description: 'biome group',
        matchPackageNames: ['@biomejs/biome'],
        groupName: 'biome',
      },
    ]

    expect(resolvePackageRules(rules, { depName: 'actions/checkout', updateType: 'digest' }).groupName).toBeUndefined()
    expect(
      resolvePackageRules(rules, { depName: 'actions/checkout', depType: 'action', updateType: 'digest' }).groupName,
    ).toBe('github action digests')
    expect(resolvePackageRules(rules, { depName: '@biomejs/biome', updateType: 'minor' }).groupName).toBe('biome')
    expect(
      resolvePackageRules(rules, { depName: 'biome-schema', packageName: '@biomejs/biome', updateType: 'minor' })
        .groupName,
    ).toBe('biome')
  })
})
