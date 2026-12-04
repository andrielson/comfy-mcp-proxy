# bun-devops-template

A GitHub template for Bun-based DevOps projects: the quality tooling, git
hooks, continuous integration and agent tooling are prewired — bring your
own code. There is no entry point (`index.ts` was intentionally removed);
start from whatever the derived project needs.

Generated with `bun init` (Bun v1.4.2); the tooling set is distilled from
[rtx-workspace](https://github.com/andrielson/rtx-workspace), the first
project built on it.

## Prerequisites

- **Bun** (1.4+) — runs the scripts, the test suite and the git hooks.
- **ShellCheck** (0.10+) — shell linting (`lint:sh` and the pre-commit
  gate). Shell _formatting_ needs no host binary: it goes through Prettier
  and `prettier-plugin-sh`.
- **Docker** — optional; only for derived projects that validate Compose
  files or build images.

## Getting started

Use this repository as a template on GitHub ("Use this template"), clone
the result, then:

```bash
bun install
```

`bun install` also activates the git hooks: the `prepare` lifecycle script
points `core.hooksPath` at `.husky/_`, so a fresh clone needs zero manual
setup.

## Commands

| Command                   | What it does                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| `bun install`             | Install dependencies (and activate the git hooks)                                            |
| `bun run lint`            | Biome check (TS family)                                                                      |
| `bun run lint:fix`        | Biome check with auto-fix                                                                    |
| `bun run lint:sh`         | ShellCheck over the tracked shell scripts outside `skills/` directories                      |
| `bun run format`          | Prettier write (markdown/YAML/shell/Dockerfile)                                              |
| `bun run format:check`    | Prettier check, no changes applied                                                           |
| `bun run typecheck`       | `tsc --noEmit`                                                                               |
| `bun run agents:generate` | Regenerate the per-agent files from `.rulesync/`, and mirror the skills in `.agents/skills/` |
| `bun run agents:check`    | Fail when the generated agent files are out of date                                          |
| `bun test`                | Run the test suite ([Bun's test runner](https://bun.com/docs/test-writer) is built in)       |
| `bun build <entry>`       | Bundle an entrypoint (`.ts`, `.html`, `.css`)                                                |

## Lint, formatting and type checking

Formatting is split between two tools with strict ownership — they never
touch the same file. Biome has precedence: Prettier is only used for what
Biome cannot handle — or does not handle stably yet.

- **Biome** owns the TS family (`ts`, `tsx`, `js`, `jsx`, `json`, `jsonc`):
  lint, formatting and import organization, configured in `biome.json`.
- **Prettier** owns Markdown (`md`, `markdown`), YAML (`yaml`, `yml`, `cff`),
  shell and Dockerfile, configured in `.prettierrc` with `prettier-plugin-sh`
  (which embeds shfmt's engine for shell). `.prettierignore` excludes the
  Biome-owned extensions so a repo-wide Prettier run never crosses the
  boundary.

Markdown and YAML are the one exception to that precedence. Biome can
format both, but upstream still lists the support as "in progress", so
`biome.json` disables its formatter for the two languages
(`markdown.formatter.enabled` and `yaml.formatter.enabled` are `false`).
Without those switches, `bun run lint:fix` would rewrite Markdown and YAML
with Biome behind Prettier's back — and since Biome does not parse
frontmatter by default, agent skill files (`SKILL.md`) would lose their
`metadata` block. Keep the switches off until Biome marks the support as
stable.

Skill directories are left alone by every formatter and linter: `.agents/skills/`
holds third-party skills whose hash the `skills` CLI checks, and
`.claude/skills/` and `.junie/skills/` are rulesync mirrors that must stay
identical to their source. Biome, Prettier and ShellCheck alike skip them
(see [Agent tooling](#agent-tooling)).

`.shellcheckrc` holds the ShellCheck policy (bash dialect, optional rules
enabled, known-noise codes disabled). `lint:sh` targets every tracked shell
script outside `skills/` directories (`git ls-files`), so it respects
`.gitignore` and stays a no-op until the project adds scripts.

## Git hooks (Husky)

Hooks run through [Husky](https://typicode.github.io/husky/) and activate
themselves (see [Getting started](#getting-started)). Hook logic is
TypeScript executed by Bun; each extensionless hook under `.husky/` is a
minimal shell shim delegating to its sibling `.ts` implementation — the
same files `lint` and `typecheck` cover.

- `pre-commit` — lint-staged runs the fixers on staged files and re-stages
  what changed (Biome and Prettier, each on the files it owns, configured
  in `.lintstagedrc.json`); then the blocking gates: ShellCheck on staged
  shell files, a check that the rulesync-generated agent files are up to
  date, and the full type check.
- `post-checkout` / `post-merge` — rerun `bun install` so `node_modules`
  never goes stale after a checkout, merge or pull.

Escape hatches for emergencies: `git commit --no-verify` skips the hook
once, and `HUSKY=0` disables Husky entirely (e.g. `HUSKY=0 bun install`
skips hook activation).

VS Code is preconfigured (`.vscode/`, `.editorconfig`) to format on save
with the same tools as the hooks: Biome for the TS family, the Prettier
extension for markdown, YAML, shell and Dockerfile.

## Continuous integration

`.github/workflows/ci.yml` runs the Biome, Prettier, `tsc` and rulesync
checks on every pull request and on every push to `main`:

- `bun install --frozen-lockfile` — `bun.lock` must match `package.json`
- `bun run lint`, `bun run format:check`, `bun run typecheck` and
  `bun run agents:check`

Bun comes from the `packageManager` field in `package.json`
(`bun-version-file` in `oven-sh/setup-bun`), so CI runs the same Bun
version as the local hooks. ShellCheck stays out of CI for now: the
GitHub-hosted runner image ships a version older than the one listed in
Prerequisites, and the template has no shell scripts yet.

## Dependency updates

Dependencies are kept current by [Renovate](https://docs.renovatebot.com/),
configured in `renovate.json`:

- **Cadence** — update PRs open on Mondays (before 06:00 UTC). Lock file
  maintenance, which refreshes the transitive dependencies in `bun.lock`,
  runs on Thursdays so the two never fight over the lockfile.
- **Grouping** — minor and patch updates share one PR; a major update gets
  a PR of its own.
- **Lockstep** — the `$schema` URL in `biome.json` carries the
  `@biomejs/biome` version, and both always travel in the same PR. The Bun
  version in `packageManager` is updated like any other dependency.
- **Automerge** — PRs for minor, patch and lock file maintenance updates
  merge themselves once CI is green; majors and everything else wait for a
  manual merge.
- **Cooldown** — a release must be three days old before it is proposed.
  Lock file maintenance is exempt: the age check cannot be applied when
  Bun regenerates the lockfile.
- **Vulnerability alerts** — direct dependencies with an
  [OSV](https://osv.dev/) advisory get a PR through the same pipeline.

### Enabling it in a derived project

`renovate.json` ships with the template, but the app does not. Install
[Renovate](https://github.com/apps/renovate) on the account or organization
that owns the derived repository, choose **Only select repositories** and
pick the project. The configuration is already on the default branch, so
there is no onboarding PR: the first update PRs arrive at the next scheduled
window. Installing the app on **All repositories** starts it in silent mode
(no PRs) until you switch it to interactive mode. Job logs are on the
[Mend Developer Portal](https://developer.mend.io).

## Agent tooling

The template ships coding-agent tooling alongside the code:

- **rulesync** — `.rulesync/` is the source of truth for the instruction
  files and permissions of the agents this repository is configured for:
  Claude Code, OpenCode, ZCode, Kilo Code and JetBrains Junie.
  [rulesync](https://github.com/dyoshikawa/rulesync) generates each agent's
  files from it — `CLAUDE.md`, `AGENTS.md`, `.junie/AGENTS.md` and the
  permission configuration — for the agents listed in `rulesync.jsonc`. It
  is a devDependency run through Bun, so no global install is needed.
- **Generated files are committed and never edited by hand.** Agents read
  them from the working tree, so a fresh clone works before `bun install`.
  Change the source instead, run `bun run agents:generate` and commit the
  result; `bun run agents:check` (also a pre-commit gate) fails when the
  generated files are stale. GitHub collapses their diffs because
  `.gitattributes` marks them `linguist-generated`.
- **Skills (`skills` CLI)** — `.agents/skills/` is the single canonical
  skills directory. Third-party skills are installed there by the
  [`skills` CLI](https://github.com/vercel-labs/skills), which records the
  source commit and a hash of every skill in `skills-lock.json`: the
  `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`) and `gh`
  (GitHub CLI invocation patterns) from `cli/cli`. OpenCode and ZCode read
  the directory directly, and the rulesync documentation says Junie does
  too; as that last point was not verified here, a second rulesync run
  (`rulesync.agents-skills.jsonc`) mirrors every skill into
  `.claude/skills/` and `.junie/skills/`. Claude Code needs the mirror: it
  does not read `.agents/skills/`. Add more with
  `bunx skills@latest add <owner/repo> --agent universal --skill <name>` and
  update with `bunx skills@latest update`, then run `bun run
agents:generate`. Always pass `--agent universal`: without it the CLI also
  links the skills into every agent it detects on the machine. The CLI sends
  usage telemetry and queries the skills.sh audits unless `DO_NOT_TRACK=1`
  is set.
- **`deepwiki`** — the one skill written in this repository, kept in
  `.agents/skills/` next to the installed ones: third-party repository
  research.
- **DeepWiki MCP** — the `deepwiki` MCP server
  (`https://mcp.deepwiki.com/mcp`) is a free, no-authentication service that
  answers questions about public GitHub repositories from AI-generated
  documentation. It is installed at user level, not by this repository:
  `.rulesync/mcp.jsonc` is empty on purpose, so no project declares a server.
- **Agent workflows** — `docs/agents/` holds the workflows for coding agents
  (issue tracker via `gh`, triage labels, domain docs); start at `AGENTS.md`
  (`CLAUDE.md` in Claude Code).

To add an agent, add it to `targets` in `rulesync.jsonc` and regenerate. To
declare a project-scoped MCP server, add it to `.rulesync/mcp.jsonc` and list
the `mcp` feature for the target. `.claude/settings.json` is generated
entirely from `.rulesync/permissions.jsonc` (permissions and enabled
plugins); Claude Code-only personal settings belong in
`.claude/settings.local.json`, which is git-ignored.

rulesync prints a warning about the trust-affecting keys it writes to
`.claude/settings.json` on every `agents:generate`. It is expected here,
since the permissions file is this repository's own; `agents:check` runs
silently. rulesync also never removes what it stops generating: a key
dropped from a source stays in its output file, and `delete` is deliberately
off in `rulesync.agents-skills.jsonc` (the sweep it enables also removes
hand-written skills). Retiring a skill or a setting is therefore manual —
delete the source and the generated copies by hand; for
`.claude/settings.json`, delete the file and regenerate.

## Conventions

- All repository content is written in English.
- Commands use long options wherever the tool provides them.
- Compose files use the long syntax for volumes and ports.
- Formatting is split with strict ownership (see
  [Lint, formatting and type checking](#lint-formatting-and-type-checking)).

The full list, including Bun-over-Node preferences and shell quoting rules,
lives in `.rulesync/rules/` (generated into `CLAUDE.md`, `AGENTS.md` and
`.junie/AGENTS.md`).
