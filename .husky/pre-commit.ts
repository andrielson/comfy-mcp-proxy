// Pre-commit hook: run the lint-staged fixers (Biome on the TS family,
// Prettier on markdown/yaml/shell/Dockerfile), then the blocking gates:
// ShellCheck on staged shell files, Compose validation on staged Compose files,
// a check that the rulesync-generated agent files are up to date, the full type
// check, and the unit suite. The container suite is deliberately not among
// them: it builds an image, so it stays a CI gate (the same split the workflow
// runs).
// Husky runs the extensionless shell shim `pre-commit`, which delegates here.
// To skip it in an emergency: `git commit --no-verify`.
import { $ } from 'bun'

const stagedFiles = async (...pathspecs: string[]): Promise<string[]> => {
  // Bun Shell interpolates each array element as its own escaped argument,
  // so filenames with whitespace are safe here.
  const listing = await $`git diff --cached --name-only --diff-filter=ACMR -- ${pathspecs}`.quiet().nothrow().text()
  return listing.split('\n').filter((file) => file.length > 0)
}

// Fixers first, as a single lint-staged invocation: it applies the fixes and
// re-stages whatever changed. The blocking verifiers below deliberately stay
// in this script instead of the lint-staged config, because lint-staged runs
// glob groups concurrently and a checker racing a writer on the same file is
// not deterministic.
const lintStaged = await $`bunx lint-staged`.nothrow()
if (lintStaged.exitCode !== 0) {
  console.error('pre-commit: lint-staged found unfixable issues. Fix the reported errors, then try again.')
  process.exit(1)
}

// Skills are third-party or generated content, so their shell scripts are not
// this repository's to lint: the `skills` CLI hashes everything it installs.
const shellFiles = await stagedFiles('*.sh', '*.bash', ':!:**/skills/**')

if (shellFiles.length > 0) {
  const shellcheck = await $`shellcheck ${shellFiles}`.nothrow()
  if (shellcheck.exitCode !== 0) {
    console.error("pre-commit: ShellCheck found issues. Run 'bun run lint:sh' for the full report.")
    process.exit(1)
  }
}

const composeFiles = await stagedFiles('*compose*.yml', '*compose*.yaml')

if (composeFiles.length > 0) {
  const compose = await $`bun run lint:compose`.nothrow()
  if (compose.exitCode !== 0) {
    console.error("pre-commit: Compose validation failed. Run 'bun run lint:compose' for details.")
    process.exit(1)
  }
}

// Unconditional on purpose: besides stale output after a `.rulesync/` change,
// it must also catch a hand edit to a generated file, which the next
// `bun run agents:generate` would overwrite.
const agentsCheck = await $`bun run agents:check`.nothrow()
if (agentsCheck.exitCode !== 0) {
  console.error(
    "pre-commit: generated agent files are out of date. Run 'bun run agents:generate' and stage the result.",
  )
  process.exit(1)
}

const typecheck = await $`bun run typecheck`.nothrow()
if (typecheck.exitCode !== 0) {
  console.error('pre-commit: type checking failed. Run `bun run typecheck` for details.')
  process.exit(1)
}

// The unit suite needs no Docker and runs in under a second; its output is
// only worth reading when it fails.
const unitSuite = await $`bun test tests/unit`.quiet().nothrow()
if (unitSuite.exitCode !== 0) {
  console.error(unitSuite.stdout.toString())
  console.error('pre-commit: the unit suite failed. Run `bun test tests/unit` for details.')
  process.exit(1)
}
