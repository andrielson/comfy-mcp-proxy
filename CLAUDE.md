# Agent guidelines

This file provides guidance to coding agents working with code in this repository.

## Repository state

This repository builds and publishes one Docker image, `ghcr.io/andrielson/comfy-mcp-proxy`: ComfyUI's MCP server (`comfy-mcp`) exposed over HTTP by `mcp-proxy`. There is no application code to write. The product is `src/Dockerfile`, which pins three third-party CLI tools on top of a base image; everything else exists to test, release and document it.

- `GLOSSARY.md` is the vocabulary (Image, CLI tool, Version pin, Unit suite, Container suite, Tests stack, Shared models directory, the two topologies). Use its terms, not the ones it lists as to avoid. `README.md` explains how the image is used.
- `src/Dockerfile` is the Image. Its `ARG *_VERSION` lines are the only place the Image's Version pins are written; `tests/Dockerfile.comfyui` and `tests/file-server/Dockerfile.file-server` are test-only Dockerfiles for the Tests stack. Tests read every expected pin from the corresponding Dockerfile, never from a constant of their own.
- `tests/unit/` is the Unit suite (no Docker), `tests/container/` the Container suite (Docker: `image.test.ts` without ComfyUI and `live.test.ts` against a live CPU-only ComfyUI through the Tests stack), `tests/compose.yaml` the Tests stack, `tests/workflows/` the API-format workflow fixtures, `tests/file-server/` the baked static file server, and `tests/helpers/` what the suites share.
- `scripts/release-image.sh`, `release.config.js` and `commitlint.config.js` are the release tooling; `.github/workflows/ci.yml` runs hygiene, the suites and the release.
- `docs/adr/` holds the decisions of record (`0001-conventional-commit-versioning-via-semantic-release.md`, `0002-per-worktree-identity-for-tests-stack.md`, `0003-shared-models-directory-as-documented-mount.md`). Read the relevant ADR before touching release tooling, the Tests stack, or model-sharing behavior.

## Commands

- `bun install` — install dependencies (also activates the git hooks, via the `prepare` script)
- `bun test` — run both suites; `bun test tests/unit` or `bun test tests/container` for one of them, `bun test -t "<name>"` for one test
- `bun run lint` / `bun run lint:fix` — Biome check (TS family), with and without auto-fix
- `bun run lint:sh` — ShellCheck over the tracked shell scripts
- `bun run lint:compose` — validate the Tests stack Compose file (`docker compose --file tests/compose.yaml config --quiet`)
- `bun run format` / `bun run format:check` — Prettier write/check (markdown, YAML, shell, Dockerfile and `Dockerfile.*`)
- `bun run typecheck` — `tsc --noEmit`
- `bun run agents:generate` / `bun run agents:check` — regenerate the per-agent configuration from `.rulesync/` (rules, skills, MCP, permissions), and verify the generated files are up to date
- `docker build --tag comfy-mcp-proxy:local src` — build the Image by hand; the context is `src`, which holds the Dockerfile and nothing else

## Testing

The two suites differ in one thing: the Unit suite needs no Docker and runs in under a second; the Container suite (`image.test.ts` and `live.test.ts`) builds the Image and the Tests stack (including a CPU-only ComfyUI image) and takes under a minute with a warm build cache, several minutes with a cold one.

- **Expected values come from the Dockerfiles.** `tests/helpers/dockerfile.ts` reads the Version pins (from `src/Dockerfile` and `tests/Dockerfile.comfyui`), the environment defaults and the pin labels; a test that needs a version asks that reader.
- **The Tests stack (`tests/compose.yaml`) is for the Container suite only.** It stands the Image up (three services covering both topologies and `COMFY_MCP_REMOTE_SHARED_MODELS=1`) next to a pinned CPU-only ComfyUI (`tests/Dockerfile.comfyui`) and a baked static file server (`tests/file-server/Dockerfile.file-server`) on one `internal: true` network with no published ports. It is never a deployment template.
- **Tests stack identity is per worktree.** `resolveComposeProject` (`tests/helpers/compose-project.ts`) records `COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-<8 hex>` in git-ignored `tests/.env` (generating or self-healing it if missing or malformed), and `tests/helpers/compose.ts` always passes `--project-name` explicitly so an exported variable cannot hijack the run. Never add top-level `name:`, `container_name`, or fixed `image:` tags to `tests/compose.yaml`; resolve container, image, volume and network names at run time. Every run opens with a defensive `down --volumes --remove-orphans` and repeats it in teardown, leaving `tests/.env` intact (see `docs/adr/0002-per-worktree-identity-for-tests-stack.md`).
- **The Container suite publishes no port and uses no repository bind mounts.** HTTP checks run from a throwaway container of the Image itself, inside the server's own Docker network (`tests/helpers/http-probe.ts`), and test assets travel through build contexts (`tests/file-server/`) or client-side `docker cp` (`tests/workflows/`), so the suite works wherever the daemon lives — including from inside another container, where a published port or a host path is out of reach.
- **Access tokens are generated at run time** (`generateAccessToken` in `tests/helpers/topologies.ts`) and reach containers through the environment. Never write one as a literal, in a test, an example or a document.
- **Without Docker (or without the Compose plugin for the live tests), the Container suite skips** with a visible notice — except in CI, where `CI` is set and the same situation fails the run.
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

- `Hygiene` — `bun install --frozen-lockfile`, commitlint on the pull request title, ShellCheck (installed in the job; the runner's apt version is too old), `bun run lint`, `bun run format:check`, `bun run agents:check`, `bun run typecheck`, `bun run lint:sh`, `bun run lint:compose` and the Unit suite.
- `Test suite` — the Container suite (`image.test.ts` and `live.test.ts`), on non-draft pull requests and on every push to `main`.
- `Release` — needs both, `main` only: semantic-release builds and publishes the Image, then tags.

The ruleset makes those two check names mandatory, so the workflow has no `paths` filter: a workflow skipped by path filtering never reports a required check. When a gate is added to the pre-commit hook, add it to the workflow too, and the other way around: the hook protects commits, the workflow protects what bots and other people push. The Container suite is the one deliberate exception — it builds an image, so it is CI-only. GitHub Actions are pinned by commit SHA with the version in a comment; keep that shape (a unit test checks it).

## Dependency updates

Renovate keeps every version current through `renovate.json` (the Mend-hosted GitHub App; the README describes what it covers). Routine version bumps are therefore not done by hand: merge the Renovate pull requests instead.

- The `src/Dockerfile` `ARG`s are the Image's Version pins. Renovate's Dockerfile support updates `UV_VERSION` in the `FROM` tag, and three regex rules update the CLI tool pins against PyPI. The test-only Dockerfiles (`tests/Dockerfile.comfyui` and `tests/file-server/Dockerfile.file-server`) are named distinctly from `Dockerfile` so the Image's `/(^|/)Dockerfile$/` regex rules never match them: `COMFYUI_VERSION` is extracted by a `github-tags` regex rule against `Comfy-Org/ComfyUI`, and the `astral/uv` and `nginx` base images use Renovate's Dockerfile support (`tests/Dockerfile.comfyui` shares `astral/uv` with `src/Dockerfile`, so one `fix` PR updates both). Because `config:recommended` inherits `:ignoreModulesAndTests` (which excludes `**/tests/**`), `renovate.json` sets an explicit non-mergeable `ignorePaths` omitting `**/tests/**` so Renovate scans both test-only Dockerfiles while keeping `node_modules` and vendor directories ignored. `UV_PYTHON_VERSION` is bumped by hand in both Dockerfiles (ComfyUI stays on Python 3.12): the rest of the base image tag must stay identical for an update to apply. The TAESD commit and SHA-256 checksums in `tests/file-server/Dockerfile.file-server` are hand-maintained constants, not Version pins.
- `tests/unit/renovate-config.test.ts` is the guard across all three Dockerfiles. Every pin needs a Renovate rule, `FROM` interpolation, or a place in that test's `handManagedPins` list, and none of the tracked Dockerfiles may be excluded by Renovate's effective `ignorePaths`. Every bump that changes the Image (`comfy-cli`, `comfy-mcp`, `mcp-proxy`, `astral/uv`) must be typed `fix` in `renovate.json`, or it merges and releases nothing; test-only dependencies (`Comfy-Org/ComfyUI`, `nginx`) must stay out of `fix` typing so test-only bumps never trigger a release.
- Minor, patch and lock file updates merge themselves once CI is green, always by squash: the repository allows no other merge method, and an explicit `rebase` automerge strategy would stop automerging. `Comfy-Org/ComfyUI` travels in a PR of its own and automerges by squash across all update types; other majors stay manual, and so does the tooling pinned in the workflow (semantic-release, its Node, ShellCheck), which never runs on a pull request.
- The `$schema` URL in `biome.json` carries the `@biomejs/biome` version. Renovate keeps both in the same PR; when bumping Biome by hand, bump the `$schema` in the same change.
- `packageManager` (Bun) is a dependency like any other. CI and Renovate both install the Bun it declares, so a `packageManager` bump is tested with the new version.
- The dependency dashboard is off on purpose: issues are the request surface for agent triage (see `docs/agents/issue-tracker.md`), and the dashboard would add a bot-authored issue to every triage.

## Claude Code specifics

`.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc` (permissions and the enabled `claude-md-management` plugin). When Claude Code offers to change it — enabling a plugin, adding a permission — mirror the change in `.rulesync/permissions.jsonc` instead, so every agent stays in step; Claude Code-only personal settings belong in `.claude/settings.local.json`, which rulesync does not manage.

Claude Code does not read `.agents/skills/`, so rulesync mirrors the skills installed there into `.claude/skills/`: treat that directory as generated in full. The same goes for `CLAUDE.md` — do not edit it in place even when a plugin or command offers to update it.

## Conventions

- Write everything the agent produces in English, regardless of the language the user speaks in the conversation (e.g., Portuguese). This covers code, code comments, documentation and any other files added to the repo, commit messages, GitHub content created via `gh` (issues, issue comments, pull request descriptions, review comments), written plans and design/spec documents produced before or during implementation, and any other generated artifact or written output. Only direct conversational replies in chat may mirror the user's language.
- Always use the long format for command arguments (e.g., `docker compose --file ... --project-name ...`, not `-f`/`-p`) — it is easier to read for someone unfamiliar with the options. This covers shell commands in general, including `RUN` statements in Dockerfiles and the repository's own shell scripts. Where a tool has no long options (e.g., BusyBox utilities in Alpine-based images), short flags are fine — leave a comment saying so.
- In Docker Compose files, prefer the long syntax too: volumes as `type:`/`source:`/`target:` entries and ports as `target:`/`published:`, not the `- source:target` or `- host:container` shorthand.
- Prefer nested `.gitignore` files (e.g., `tests/.gitignore`) instead of including everything in the root `.gitignore`.
- Keep `README.md` current. Whenever the project is modified, check whether the README still reflects reality — objective, architecture, setup commands, tests — and update it in the same change whenever it does not.
- Lint, formatting and type checking are enforced by two formatters with strict ownership plus `tsc`. Biome owns the TS family (`ts`, `tsx`, `js`, `jsx`, `json`, `jsonc`) via `bun run lint` (check) and `bun run lint:fix` (auto-fix); Prettier owns Markdown (`md`, `markdown`), YAML (`yaml`, `yml`, `cff`), shell, `Dockerfile` and `Dockerfile.*` (via `.prettierrc` overrides and `.lintstagedrc.json`'s `**/Dockerfile{,.*}`) via `bun run format` (write) and `bun run format:check`, using `prettier-plugin-sh` (policy in `.prettierrc`); `bun run typecheck` runs `tsc --noEmit`. The two formatters must never own the same file — `.prettierignore` excludes the Biome-owned extensions so a repo-wide Prettier run never crosses the boundary (and also excludes `tests/.env*` with `!tests/.env*.example`, because Prettier does not read nested `.gitignore` files and `prettier-plugin-sh` formats dotenv files by default), and `biome.json` turns the Biome formatter off for Markdown and YAML (`markdown.formatter.enabled` and `yaml.formatter.enabled` are `false`) so a repo-wide Biome run never crosses it the other way.
- Biome has precedence over Prettier: Prettier is only used for file types Biome cannot handle. Markdown and YAML are the one exception, and it is deliberate: Biome can format both, but its support is still listed as in progress upstream and its Markdown formatter does not parse frontmatter by default, so both stay with Prettier and the two switches above stay off. Revisit only when Biome marks the support as stable. Whenever a file type moves from one tool to the other, move it everywhere in the same change — `biome.json`, `.prettierignore`, `.lintstagedrc.json`, `.vscode/settings.json` and the docs describing the split (this file and `README.md`).
- Never turn Biome's Markdown formatter back on without enabling `markdown.parser.frontmatter` first. Biome does not parse frontmatter by default, so the YAML between the `---` lines is read as Markdown and rewritten: a nested `metadata:` block becomes a null key plus top-level siblings, which breaks agent skill files (`SKILL.md`). `bunx biome migrate` does not enable it on its own (`biome migrate prettier` does; see biomejs/biome#13267 and #13570), so a configuration that migrates cleanly can still rewrite frontmatter.
- Git hooks run through Husky and activate themselves: the `prepare` lifecycle script runs on every `bun install` and points `core.hooksPath` at `.husky/_`, so a fresh clone needs zero manual setup. Escape hatches: `git commit --no-verify` skips a hook once, `HUSKY=0` disables Husky entirely. Hook logic is always written in TypeScript executed by Bun. Because Husky runs hook files through `sh` (a Bun shebang would not be honored), every extensionless hook under `.husky/` is a minimal shell shim delegating to its sibling `.ts` implementation — `exec bun "$(dirname -- "$0")/<hook>.ts" "$@"` — which is the only place Biome and `tsc` see the hooks (`tsconfig.json` includes `.husky/` explicitly because TypeScript's `**` skips dot-directories; `biome.json` mirrors the include); new hooks must follow this shape. To run subprocesses, hooks use the Bun Shell — `import { $ } from "bun";` — whenever possible, in preference to `Bun.spawn`. Three hooks exist: `pre-commit` runs lint-staged first — the fixers in `.lintstagedrc.json` (Biome and Prettier on staged files, re-staging whatever changed; blocking verifiers deliberately stay out of lint-staged because it runs glob groups concurrently and a checker racing a writer is not deterministic) — then the gates: ShellCheck on staged shell files, Compose validation (`bun run lint:compose`) when a Compose file (`*compose*.yml`, `*compose*.yaml`) is staged, a check that the rulesync-generated agent files are up to date, the full type check, and the Unit suite (`bun test tests/unit`: no Docker, under a second — a suite that built an image would not belong in a commit hook); `post-checkout` and `post-merge` rerun `bun install` unconditionally (a no-op install is sub-second, and file checkouts can also restore dependency manifests from another commit).
- Whenever information about a third-party project is needed (APIs, CLI, runtime behavior, releases, internals), research it through the `deepwiki` MCP against that project's GitHub repository (e.g., Bun via `oven-sh/bun`). The `deepwiki` skill in `.agents/skills/deepwiki/` describes the workflow. The MCP server itself is installed at user level and is not declared by this repository (`.rulesync/mcp.jsonc` is empty on purpose), so it is available in every project of the user who installed it.
- Instruction files and permissions are generated by [rulesync](https://github.com/dyoshikawa/rulesync) from `.rulesync/`: the rules in `.rulesync/rules/` become the instruction files (`CLAUDE.md`, `AGENTS.md`, `.junie/AGENTS.md`), and `.rulesync/permissions.jsonc` becomes the permission configuration of the agents listed in `rulesync.jsonc`. Never edit a generated file by hand — `bun run agents:generate` overwrites it, and the pre-commit gate rejects stale output. Change the source instead, then run `bun run agents:generate`: a rule file under `.rulesync/rules/` (numeric prefixes fix the order, which is lexicographic), a permission or Claude Code setting in `.rulesync/permissions.jsonc`, or an agent in the `targets` list of `rulesync.jsonc`. Declare MCP servers in `.rulesync/mcp.jsonc` and list the `mcp` feature for the target; none is declared today because servers are installed at user level. rulesync never deletes a generated file, and a key dropped from a source is not removed from its output: `.claude/settings.json` keeps it and `agents:check` still passes. Retiring something is therefore manual — delete the leftover by hand (for `.claude/settings.json`, delete the file and regenerate). `.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc`; when Claude Code offers to change it, mirror the change there instead, and keep Claude Code-only personal settings in `.claude/settings.local.json`, which rulesync does not manage.
- `.agents/skills/` is the single canonical skills directory. OpenCode and ZCode read it directly, and so does Junie according to the rulesync documentation; Claude Code does not. A second rulesync run, configured in `rulesync.agents-skills.jsonc`, mirrors the skills as plain copies into `.claude/skills/` and `.junie/skills/` (Junie is included because that point was not verified against Junie itself), so treat those two directories as generated in full. Third-party skills are added with `bunx skills@latest add <owner/repo> --agent universal --skill <name>` and updated with `bunx skills@latest update`, never edited: `--agent universal` keeps the CLI from linking skills into the agent directories it detects on the machine. `deepwiki` is maintained by hand. `delete` is deliberately off in `rulesync.agents-skills.jsonc` (with it on, the orphan sweep also removes hand-written skills), so retiring a skill is manual: remove it from `.agents/skills/` (`bunx skills@latest remove <name>` for a CLI-installed one) and delete its mirrored copies by hand.
- Skill directories are left alone by every linter and formatter in this repository (Biome, Prettier, ShellCheck). The `skills` CLI records a hash of each third-party skill it installs, so any reformatting would make it look tampered with, and the mirrors rulesync writes must stay identical to their source. Hand-written skills such as `deepwiki` are not linted either.
- Shell scripts are linted with ShellCheck via `bun run lint:sh`, over the tracked shell scripts outside `skills/` directories, using the local `shellcheck` binary (see the README prerequisites); `.shellcheckrc` holds the repo-wide ShellCheck policy (bash dialect, enabled optional rules, disabled codes). Formatting goes through Prettier with `prettier-plugin-sh`, which embeds the shfmt engine — no host `shfmt` binary is needed — via `bun run format` / `bun run format:check`, with the shell policy (indent, `switchCaseIndent`, `spaceRedirects`, `binaryNextLine`) living in `.prettierrc`. The pre-commit hook runs ShellCheck on staged shell files, with the same exclusion; their formatting rides the same lint-staged Prettier task as every other Prettier-owned file.
- In shell scripts, prefer single quotes for literal strings without expansions; switch to double quotes as soon as the string contains a variable or command substitution (ShellCheck's SC2016 flags the mistake). prettier-plugin-sh preserves quote style, so this is an authoring convention enforced by review, not by tooling.
