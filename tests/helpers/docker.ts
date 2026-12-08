// The Docker CLI, always invoked as an argument vector and never through a
// shell: nothing built here is parsed by anything but `docker` itself.
import { $ } from 'bun'

import { execFileSync } from 'node:child_process'

import { dockerfileContextDirectory, dockerfilePath } from './repository.ts'

export interface CommandResult {
  exitCode: number
  stdout: string
  stderr: string
}

export interface BinaryCommandResult {
  exitCode: number
  stdout: Uint8Array
  stderr: string
}

// Runs `docker <arguments>` and reports instead of throwing, for the callers
// that inspect the exit code or clean up unconditionally.
export const runDocker = async (
  arguments_: readonly string[],
  environment?: Record<string, string>,
): Promise<CommandResult> => {
  const command = $`docker ${arguments_}`.quiet().nothrow()
  const result = environment === undefined ? await command : await command.env({ ...process.env, ...environment })
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  }
}

// Runs `docker <arguments>` and returns raw standard output bytes without UTF-8
// decoding, for binary payloads such as model files read from a volume.
export const runDockerBytes = async (
  arguments_: readonly string[],
  environment?: Record<string, string>,
): Promise<BinaryCommandResult> => {
  const command = $`docker ${arguments_}`.quiet().nothrow()
  const result = environment === undefined ? await command : await command.env({ ...process.env, ...environment })
  return {
    exitCode: result.exitCode,
    stdout: new Uint8Array(result.stdout),
    stderr: result.stderr.toString(),
  }
}

// Runs `docker <arguments>` and returns its standard output, or throws with
// the command and its standard error.
export const docker = async (...arguments_: string[]): Promise<string> => {
  const result = await runDocker(arguments_)
  if (result.exitCode !== 0) {
    throw new Error(`docker ${arguments_.join(' ')} exited with code ${result.exitCode}\n${result.stderr.trim()}`)
  }
  return result.stdout
}

// Runs `docker <arguments>` and returns its raw standard output bytes, or
// throws with the command and its standard error.
export const dockerBytes = async (...arguments_: string[]): Promise<Uint8Array> => {
  const result = await runDockerBytes(arguments_)
  if (result.exitCode !== 0) {
    throw new Error(`docker ${arguments_.join(' ')} exited with code ${result.exitCode}\n${result.stderr.trim()}`)
  }
  return result.stdout
}

let dockerAvailable: boolean | undefined

// One `docker info` probe per test process. A missing binary, a non-zero exit
// and a daemon that does not answer within ten seconds all count as
// unavailable.
export const isDockerAvailable = (): boolean => {
  if (dockerAvailable === undefined) {
    try {
      execFileSync('docker', ['info'], { timeout: 10_000, stdio: 'ignore' })
      dockerAvailable = true
    } catch {
      dockerAvailable = false
    }
  }
  return dockerAvailable
}

// One tag per Dockerfile content: parallel runs in different worktrees never
// overwrite each other's image, and an unchanged Dockerfile resolves to the
// image BuildKit already holds.
export const testImageTag = async (): Promise<string> => {
  const digest = new Bun.CryptoHasher('sha256').update(await Bun.file(dockerfilePath).bytes()).digest('hex')
  return `comfy-mcp-proxy:test-${digest.slice(0, 12)}`
}

// Builds the image under test and returns its tag. BuildKit's cache makes a
// rebuild with an unchanged Dockerfile a matter of seconds.
export const buildTestImage = async (): Promise<string> => {
  const tag = await testImageTag()
  const result = await runDocker(['build', '--tag', tag, '--file', dockerfilePath, dockerfileContextDirectory])
  if (result.exitCode !== 0) {
    throw new Error(`the image build failed (exit code ${result.exitCode})\n${result.stderr.trim()}`)
  }
  return tag
}
