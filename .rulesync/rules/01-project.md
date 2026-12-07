---
root: true
targets:
  - "*"
---

# Agent guidelines

This file provides guidance to coding agents working with code in this repository.

## Repository state

This repository builds and publishes one Docker image, `ghcr.io/andrielson/comfy-mcp-proxy`: ComfyUI's MCP server (`comfy-mcp`) exposed over HTTP by `mcp-proxy`. There is no application code to write. The product is `src/Dockerfile`, which pins three third-party CLI tools on top of a base image; everything else exists to test, release and document it.

- `GLOSSARY.md` is the vocabulary (Image, CLI tool, Version pin, Unit suite, Container suite, the two topologies). Use its terms, not the ones it lists as to avoid. `README.md` explains how the image is used.
- `src/Dockerfile` is the Image. Its `ARG *_VERSION` lines are the only place a version is ever written: tests read the pins from there, never from a constant of their own.
- `tests/unit/` is the Unit suite (no Docker), `tests/container/` the Container suite (Docker), and `tests/helpers/` what they share.
- `scripts/release-image.sh`, `release.config.js` and `commitlint.config.js` are the release tooling; `.github/workflows/ci.yml` runs hygiene, the suites and the release.
- `docs/adr/` holds the decisions of record. Read the one on versioning before touching the release tooling.

## Commands

- `bun install` — install dependencies (also activates the git hooks, via the `prepare` script)
- `bun test` — run both suites; `bun test tests/unit` or `bun test tests/container` for one of them, `bun test -t "<name>"` for one test
- `bun run lint` / `bun run lint:fix` — Biome check (TS family), with and without auto-fix
- `bun run lint:sh` — ShellCheck over the tracked shell scripts
- `bun run format` / `bun run format:check` — Prettier write/check (markdown, YAML, shell, Dockerfile)
- `bun run typecheck` — `tsc --noEmit`
- `bun run agents:generate` / `bun run agents:check` — regenerate the per-agent configuration from `.rulesync/` (rules, skills, MCP, permissions), and verify the generated files are up to date
- `docker build --tag comfy-mcp-proxy:local src` — build the Image by hand; the context is `src`, which holds the Dockerfile and nothing else

## Testing

The two suites differ in one thing: the Unit suite needs no Docker and runs in under a second; the Container suite builds the Image and takes about half a minute with a warm build cache, minutes with a cold one.

- **Expected values come from the Dockerfile.** `tests/helpers/dockerfile.ts` reads the version pins, the environment defaults and the pin labels; a test that needs a version asks that reader.
- **The Container suite publishes no port.** Its HTTP checks run from a throwaway container of the Image itself, inside the server's own Docker network (`tests/helpers/http-probe.ts`), so the suite works wherever the daemon lives — including from inside another container, where a published port is out of reach.
- **Access tokens are generated at run time** (`generateAccessToken` in `tests/helpers/topologies.ts`) and reach containers through the environment. Never write one as a literal, in a test, an example or a document.
- **Without Docker, the Container suite skips** with a visible notice — except in CI, where `CI` is set and the same situation fails the run.
- **Invoke external programs with argument vectors, never through a shell string**: Bun Shell with an array interpolation (`$`docker ${arguments_}``, which escapes each element) or `node:child_process` with an argv array.

## TypeScript strictness (tsconfig.json)

- `strict` and `noUncheckedIndexedAccess` are on — indexing an array/map yields `T | undefined`.
- `verbatimModuleSyntax` is on — type-only imports must use `import type { ... }`.
- `allowImportingTsExtensions` is on — relative imports may include the `.ts` extension.

## Code style (Biome, `biome.json`)

- Single quotes (JSX included), semicolons omitted (`asNeeded`), 2-space indent, 120-column lines.
- Imports are auto-organized into blank-line-separated groups, in order: `bun:*` → `node:*` → packages → aliases → relative paths.
- `package.json` keys are kept sorted (`useSortedPackageJson`).

`bun run lint:fix` and the pre-commit lint-staged fixers correct style automatically, but matching it upfront avoids churn.

## Bun over Node.js

Default to using Bun instead of Node.js.

- Use `bun test` instead of `jest` or `vitest`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

### Testing

Use `bun test` to run tests.

```ts#index.test.ts
import { test, expect } from "bun:test";

test("hello world", () => {
  expect(1).toBe(1);
});
```

For more information, read the Bun API docs in `node_modules/bun-types/docs/**.mdx`.

## Agent skills

All skills live in `.agents/skills/`, so every agent this repository is configured for sees them. Most are third-party and installed by the `skills` CLI: the `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`; the workflow docs in `docs/agents/` describe how those skills are configured here) and `gh` (GitHub CLI invocation patterns: `--json` structured output, pagination limits, search vs. list, `gh api` fallbacks). `deepwiki` (third-party repo research; see Conventions) is maintained by hand. rulesync mirrors the skills into the agents that do not read `.agents/skills/` (see Conventions).

### Issue tracker

Issues are tracked in GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single context: `GLOSSARY.md` at the repo root and `docs/adr/` next to it. Read both before exploring, add a term to the glossary the moment it is resolved, and record a decision in `docs/adr/` only when it is hard to reverse, surprising without context and the result of a real trade-off. See `docs/agents/domain.md`.

## Branches and releases

- `main` accepts changes only through pull requests (a repository ruleset requires the `Hygiene` and `Test suite` checks and an up-to-date branch). Work on a branch; never commit to `main`.
- Versions come from the conventional-commit history, through semantic-release; nothing in the repository carries a version (`package.json` has no `version`). Pull request titles are commitlint-checked and become the commit on merge, so title them as conventional commits: `feat:` and `fix:` release, `docs:`, `test:`, `ci:` and `chore:` do not.
- `scripts/release-image.sh` pushes the image before the git tag lands, and `tests/unit/release-image.test.ts` pins its exact command line: change the two together. Never add `@semantic-release/git` or `@semantic-release/npm` (the reasons are in `docs/adr/0001-conventional-commit-versioning-via-semantic-release.md`).

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`, with Bun taken from the `packageManager` field in `package.json`:

- `Hygiene` — `bun install --frozen-lockfile`, commitlint on the pull request title, ShellCheck (installed in the job; the runner's apt version is too old), `bun run lint`, `bun run format:check`, `bun run agents:check`, `bun run typecheck`, `bun run lint:sh` and the Unit suite.
- `Test suite` — the Container suite, on non-draft pull requests and on every push to `main`.
- `Release` — needs both, `main` only: semantic-release builds and publishes the Image, then tags.

The ruleset makes those two check names mandatory, so the workflow has no `paths` filter: a workflow skipped by path filtering never reports a required check. When a gate is added to the pre-commit hook, add it to the workflow too, and the other way around: the hook protects commits, the workflow protects what bots and other people push. The Container suite is the one deliberate exception — it builds an image, so it is CI-only. GitHub Actions are pinned by commit SHA with the version in a comment; keep that shape (a unit test checks it).

## Dependency updates

Renovate keeps every version current through `renovate.json` (the Mend-hosted GitHub App; the README describes what it covers). Routine version bumps are therefore not done by hand: merge the Renovate pull requests instead.

- The Dockerfile `ARG`s are the Image's pins. Renovate's Dockerfile support updates `UV_VERSION` in the `FROM` tag, and three regex rules update the CLI tool pins against PyPI. `UV_PYTHON_VERSION` is bumped by hand: the rest of the base image tag must stay identical for an update to apply.
- `tests/unit/renovate-config.test.ts` is the guard. A new pin needs a Renovate rule (or a place in that test's hand-managed list), and a bump that changes the Image must be typed `fix` in `renovate.json`, or it merges and releases nothing.
- Minor, patch and lock file updates merge themselves once CI is green, always by squash: the repository allows no other merge method, and an explicit `rebase` automerge strategy would stop automerging. Majors stay manual, and so does the tooling pinned in the workflow (semantic-release, its Node, ShellCheck), which never runs on a pull request.
- The `$schema` URL in `biome.json` carries the `@biomejs/biome` version. Renovate keeps both in the same PR; when bumping Biome by hand, bump the `$schema` in the same change.
- `packageManager` (Bun) is a dependency like any other. CI and Renovate both install the Bun it declares, so a `packageManager` bump is tested with the new version.
- The dependency dashboard is off on purpose: issues are the request surface for agent triage (see `docs/agents/issue-tracker.md`), and the dashboard would add a bot-authored issue to every triage.
