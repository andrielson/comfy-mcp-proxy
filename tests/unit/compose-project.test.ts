// Unit suite for the per-worktree Tests stack identity: creation, reuse,
// self-healing of malformed records and uniqueness across worktrees.
import { afterEach, describe, expect, test } from 'bun:test'

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { resolveComposeProject } from '../helpers/compose-project.ts'

const projectPattern = /^comfy-mcp-proxy-tests-[0-9a-f]{8}$/

const temporaryDirectories: string[] = []

const createTemporaryEnvPath = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'comfy-mcp-proxy-compose-project-'))
  temporaryDirectories.push(directory)
  return join(directory, '.env')
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

describe('resolveComposeProject', () => {
  test('generates and persists a fresh identity when the record is missing', async () => {
    const envPath = createTemporaryEnvPath()
    const project = await resolveComposeProject(envPath)
    expect(project).toMatch(projectPattern)
    expect(await Bun.file(envPath).text()).toBe(`COMPOSE_PROJECT_NAME=${project}\n`)
  })

  test('reuses a valid recorded identity verbatim', async () => {
    const envPath = createTemporaryEnvPath()
    const existing = 'comfy-mcp-proxy-tests-a1b2c3d4'
    await Bun.write(envPath, `COMPOSE_PROJECT_NAME=${existing}\n`)
    expect(await resolveComposeProject(envPath)).toBe(existing)
    expect(await Bun.file(envPath).text()).toBe(`COMPOSE_PROJECT_NAME=${existing}\n`)
  })

  test('reuses a valid recorded identity without a trailing newline', async () => {
    const envPath = createTemporaryEnvPath()
    const existing = 'comfy-mcp-proxy-tests-00ff11ee'
    await Bun.write(envPath, `COMPOSE_PROJECT_NAME=${existing}`)
    expect(await resolveComposeProject(envPath)).toBe(existing)
  })

  test.each([
    ['empty file', ''],
    ['wrong prefix', 'COMPOSE_PROJECT_NAME=other-project-a1b2c3d4\n'],
    ['uppercase hex', 'COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-A1B2C3D4\n'],
    ['too few hex digits', 'COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-a1b2c3\n'],
    ['too many hex digits', 'COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-a1b2c3d4e\n'],
    ['extra lines', 'COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-a1b2c3d4\nEXTRA=1\n'],
    ['wrong variable name', 'PROJECT_NAME=comfy-mcp-proxy-tests-a1b2c3d4\n'],
  ])('self-heals a malformed record (%s)', async (_label, content) => {
    const envPath = createTemporaryEnvPath()
    await Bun.write(envPath, content)
    const healed = await resolveComposeProject(envPath)
    expect(healed).toMatch(projectPattern)
    expect(await Bun.file(envPath).text()).toBe(`COMPOSE_PROJECT_NAME=${healed}\n`)
  })

  test('generates distinct identities for two fresh records', async () => {
    const first = await resolveComposeProject(createTemporaryEnvPath())
    const second = await resolveComposeProject(createTemporaryEnvPath())
    expect(first).toMatch(projectPattern)
    expect(second).toMatch(projectPattern)
    expect(first).not.toBe(second)
  })
})
