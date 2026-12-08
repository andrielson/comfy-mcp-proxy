// Per-worktree Tests stack identity. Each worktree holds its own Compose
// project name as COMPOSE_PROJECT_NAME in a git-ignored tests/.env file, so
// parallel runs across worktrees stay isolated and flagless manual `docker
// compose` calls from tests/ target the same project.
import { randomBytes } from 'node:crypto'

import { testsEnvPath } from './repository.ts'

export const composeProjectPrefix = 'comfy-mcp-proxy-tests-'

const recordedProjectPattern = /^COMPOSE_PROJECT_NAME=(comfy-mcp-proxy-tests-[0-9a-f]{8})\n?$/

// Returns the worktree's Compose project name from `envPath`, generating and
// persisting a fresh identity whenever the record is missing or malformed.
export const resolveComposeProject = async (envPath: string = testsEnvPath): Promise<string> => {
  let content = ''
  try {
    content = await Bun.file(envPath).text()
  } catch {
    content = ''
  }
  const recorded = recordedProjectPattern.exec(content)?.[1]
  if (recorded !== undefined) {
    return recorded
  }
  const project = `${composeProjectPrefix}${randomBytes(4).toString('hex')}`
  await Bun.write(envPath, `COMPOSE_PROJECT_NAME=${project}\n`)
  return project
}
