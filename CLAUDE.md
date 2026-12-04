# Agent guidelines

This file provides guidance to coding agents working with code in this repository.

## Repository state

This is a GitHub template for Bun-based DevOps projects (created with `bun init`, Bun v1.4.2). There is no entry point — `index.ts` was intentionally removed; bring your own code. The quality tooling is prewired: Biome and Prettier with strict ownership, ShellCheck, `tsc`, Husky hooks (activated by `bun install`), continuous integration (`.github/workflows/ci.yml`), automated dependency updates (Renovate, `renovate.json`), and the agent tooling described below. The `.husky/*.ts` hooks count as TypeScript inputs, so `bun run typecheck` passes even before any source file exists.

## Commands

- `bun install` — install dependencies (also activates the git hooks, via the `prepare` script)
- `bun run <file>` — run a script directly
- `bun test` — run all tests; `bun test path/to/file.test.ts` for one file, `bun test -t "<name>"` for one test
- `bun run lint` / `bun run lint:fix` — Biome check (TS family), with and without auto-fix
- `bun run lint:sh` — ShellCheck over the tracked shell scripts
- `bun run format` / `bun run format:check` — Prettier write/check (markdown, YAML, shell, Dockerfile)
- `bun run typecheck` — `tsc --noEmit`
- `bun run agents:generate` / `bun run agents:check` — regenerate the per-agent configuration from `.rulesync/` (rules, skills, MCP, permissions), and verify the generated files are up to date
- `bun build <entry.ts|entry.html|entry.css>` — bundle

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

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.

### APIs

- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.
- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.
- `Bun.redis` for Redis. Don't use `ioredis`.
- `Bun.sql` for Postgres. Don't use `pg` or `postgres.js`.
- `WebSocket` is built-in. Don't use `ws`.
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

### Frontend

Use HTML imports with `Bun.serve()`. Don't use `vite`. HTML imports fully support React, CSS, Tailwind.

Server:

```ts#index.ts
import index from "./index.html"

Bun.serve({
  routes: {
    "/": index,
    "/api/users/:id": {
      GET: (req) => {
        return new Response(JSON.stringify({ id: req.params.id }));
      },
    },
  },
  // optional websocket support
  websocket: {
    open: (ws) => {
      ws.send("Hello, world!");
    },
    message: (ws, message) => {
      ws.send(message);
    },
    close: (ws) => {
      // handle close
    }
  },
  development: {
    hmr: true,
    console: true,
  }
})
```

HTML files can import .tsx, .jsx or .js files directly and Bun's bundler will transpile & bundle automatically. `<link>` tags can point to stylesheets and Bun's CSS bundler will bundle.

```html#index.html
<html>
  <body>
    <h1>Hello, world!</h1>
    <script type="module" src="./frontend.tsx"></script>
  </body>
</html>
```

With the following `frontend.tsx`:

```tsx#frontend.tsx
import React from "react";
import { createRoot } from "react-dom/client";

// import .css files directly and it works
import './index.css';

const root = createRoot(document.body);

export default function Frontend() {
  return <h1>Hello, world!</h1>;
}

root.render(<Frontend />);
```

Then, run index.ts

```sh
bun --hot ./index.ts
```

For more information, read the Bun API docs in `node_modules/bun-types/docs/**.mdx`.

## Agent skills

All skills live in `.agents/skills/`, so every agent this repository is configured for sees them. Most are third-party and installed by the `skills` CLI: the `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`; the workflow docs in `docs/agents/` describe how those skills are configured here) and `gh` (GitHub CLI invocation patterns: `--json` structured output, pagination limits, search vs. list, `gh api` fallbacks). `deepwiki` (third-party repo research; see Conventions) is maintained by hand. rulesync mirrors the skills into the agents that do not read `.agents/skills/` (see Conventions).

### Issue tracker

Issues are tracked in GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root, created lazily when terms or decisions actually get resolved. See `docs/agents/domain.md`.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`: `bun install --frozen-lockfile`, `bun run lint`, `bun run format:check`, `bun run agents:check` and `bun run typecheck`, with Bun taken from the `packageManager` field in `package.json`. ShellCheck is local-only for now (the runner image ships a version older than the one the README requires). When a gate is added to the pre-commit hook — `bun test`, once tests exist — add it to the workflow too, and the other way around: the hook protects commits, the workflow protects what bots and other people push.

## Dependency updates

Renovate keeps dependencies current through `renovate.json` (the Mend-hosted GitHub App; cadence and grouping are described in the README). Routine version bumps are therefore not done by hand: merge the Renovate PRs instead.

- Minor, patch and lock file maintenance PRs merge themselves once CI is green. Majors and everything else need a manual merge, after the usual checks.
- The `$schema` URL in `biome.json` carries the `@biomejs/biome` version. Renovate keeps both in the same PR; when bumping Biome by hand, bump the `$schema` in the same change.
- `packageManager` (Bun) is a dependency like any other. CI and Renovate both install the Bun it declares, so a `packageManager` bump is tested with the new version.
- The dependency dashboard is off on purpose: issues are the request surface for agent triage (see `docs/agents/issue-tracker.md`), and the dashboard would add a bot-authored issue to every triage.

## Claude Code specifics

`.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc` (permissions and the enabled `claude-md-management` plugin). When Claude Code offers to change it — enabling a plugin, adding a permission — mirror the change in `.rulesync/permissions.jsonc` instead, so every agent stays in step; Claude Code-only personal settings belong in `.claude/settings.local.json`, which rulesync does not manage.

Claude Code does not read `.agents/skills/`, so rulesync mirrors the skills installed there into `.claude/skills/`: treat that directory as generated in full. The same goes for `CLAUDE.md` — do not edit it in place even when a plugin or command offers to update it.

## Conventions

- Write everything the agent produces in English, regardless of the language the user speaks in the conversation (e.g., Portuguese). This covers code, code comments, documentation and any other files added to the repo, commit messages, GitHub content created via `gh` (issues, issue comments, pull request descriptions, review comments), written plans and design/spec documents produced before or during implementation, and any other generated artifact or written output. Only direct conversational replies in chat may mirror the user's language.
- Always use the long format for command arguments (e.g., `docker compose --file ... --project-name ...`, not `-f`/`-p`) — it is easier to read for someone unfamiliar with the options. This covers shell commands in general, including `RUN` statements in Dockerfiles and the shell scripts of projects derived from this template. Where a tool has no long options (e.g., BusyBox utilities in Alpine-based images), short flags are fine — leave a comment saying so.
- In Docker Compose files, prefer the long syntax too: volumes as `type:`/`source:`/`target:` entries and ports as `target:`/`published:`, not the `- source:target` or `- host:container` shorthand.
- Prefer nested `.gitignore` files (e.g., `tests/.gitignore`) instead of including everything in the root `.gitignore`.
- Keep `README.md` current. Whenever the project is modified, check whether the README still reflects reality — objective, architecture, setup commands, tests — and update it in the same change whenever it does not.
- Lint, formatting and type checking are enforced by two formatters with strict ownership plus `tsc`. Biome owns the TS family (`ts`, `tsx`, `js`, `jsx`, `json`, `jsonc`) via `bun run lint` (check) and `bun run lint:fix` (auto-fix); Prettier owns Markdown (`md`, `markdown`), YAML (`yaml`, `yml`, `cff`), shell and Dockerfile via `bun run format` (write) and `bun run format:check`, using `prettier-plugin-sh` (policy in `.prettierrc`); `bun run typecheck` runs `tsc --noEmit`. The two formatters must never own the same file — `.prettierignore` excludes the Biome-owned extensions so a repo-wide Prettier run never crosses the boundary, and `biome.json` turns the Biome formatter off for Markdown and YAML (`markdown.formatter.enabled` and `yaml.formatter.enabled` are `false`) so a repo-wide Biome run never crosses it the other way.
- Biome has precedence over Prettier: Prettier is only used for file types Biome cannot handle. Markdown and YAML are the one exception, and it is deliberate: Biome can format both, but its support is still listed as in progress upstream and its Markdown formatter does not parse frontmatter by default, so both stay with Prettier and the two switches above stay off. Revisit only when Biome marks the support as stable. Whenever a file type moves from one tool to the other, move it everywhere in the same change — `biome.json`, `.prettierignore`, `.lintstagedrc.json`, `.vscode/settings.json` and the docs describing the split (this file and `README.md`).
- Never turn Biome's Markdown formatter back on without enabling `markdown.parser.frontmatter` first. Biome does not parse frontmatter by default, so the YAML between the `---` lines is read as Markdown and rewritten: a nested `metadata:` block becomes a null key plus top-level siblings, which breaks agent skill files (`SKILL.md`). `bunx biome migrate` does not enable it on its own (`biome migrate prettier` does; see biomejs/biome#13267 and #13570), so a configuration that migrates cleanly can still rewrite frontmatter.
- Git hooks run through Husky and activate themselves: the `prepare` lifecycle script runs on every `bun install` and points `core.hooksPath` at `.husky/_`, so a fresh clone needs zero manual setup. Escape hatches: `git commit --no-verify` skips a hook once, `HUSKY=0` disables Husky entirely. Hook logic is always written in TypeScript executed by Bun. Because Husky runs hook files through `sh` (a Bun shebang would not be honored), every extensionless hook under `.husky/` is a minimal shell shim delegating to its sibling `.ts` implementation — `exec bun "$(dirname -- "$0")/<hook>.ts" "$@"` — which is the only place Biome and `tsc` see the hooks (`tsconfig.json` includes `.husky/` explicitly because TypeScript's `**` skips dot-directories; `biome.json` mirrors the include); new hooks must follow this shape. To run subprocesses, hooks use the Bun Shell — `import { $ } from "bun";` — whenever possible, in preference to `Bun.spawn`. Three hooks exist: `pre-commit` runs lint-staged first — the fixers in `.lintstagedrc.json` (Biome and Prettier on staged files, re-staging whatever changed; blocking verifiers deliberately stay out of lint-staged because it runs glob groups concurrently and a checker racing a writer is not deterministic) — then the gates: ShellCheck on staged shell files, a check that the rulesync-generated agent files are up to date, and the full type check; `post-checkout` and `post-merge` rerun `bun install` unconditionally (a no-op install is sub-second, and file checkouts can also restore dependency manifests from another commit).
- Whenever information about a third-party project is needed (APIs, CLI, runtime behavior, releases, internals), research it through the `deepwiki` MCP against that project's GitHub repository (e.g., Bun via `oven-sh/bun`). The `deepwiki` skill in `.agents/skills/deepwiki/` describes the workflow. The MCP server itself is installed at user level and is not declared by this repository (`.rulesync/mcp.jsonc` is empty on purpose), so it is available in every project of the user who installed it.
- Instruction files and permissions are generated by [rulesync](https://github.com/dyoshikawa/rulesync) from `.rulesync/`: the rules in `.rulesync/rules/` become the instruction files (`CLAUDE.md`, `AGENTS.md`, `.junie/AGENTS.md`), and `.rulesync/permissions.jsonc` becomes the permission configuration of the agents listed in `rulesync.jsonc`. Never edit a generated file by hand — `bun run agents:generate` overwrites it, and the pre-commit gate rejects stale output. Change the source instead, then run `bun run agents:generate`: a rule file under `.rulesync/rules/` (numeric prefixes fix the order, which is lexicographic), a permission or Claude Code setting in `.rulesync/permissions.jsonc`, or an agent in the `targets` list of `rulesync.jsonc`. Declare MCP servers in `.rulesync/mcp.jsonc` and list the `mcp` feature for the target; none is declared today because servers are installed at user level. rulesync never deletes a generated file, and a key dropped from a source is not removed from its output: `.claude/settings.json` keeps it and `agents:check` still passes. Retiring something is therefore manual — delete the leftover by hand (for `.claude/settings.json`, delete the file and regenerate). `.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc`; when Claude Code offers to change it, mirror the change there instead, and keep Claude Code-only personal settings in `.claude/settings.local.json`, which rulesync does not manage.
- `.agents/skills/` is the single canonical skills directory. OpenCode and ZCode read it directly, and so does Junie according to the rulesync documentation; Claude Code does not. A second rulesync run, configured in `rulesync.agents-skills.jsonc`, mirrors the skills as plain copies into `.claude/skills/` and `.junie/skills/` (Junie is included because that point was not verified against Junie itself), so treat those two directories as generated in full. Third-party skills are added with `bunx skills@latest add <owner/repo> --agent universal --skill <name>` and updated with `bunx skills@latest update`, never edited: `--agent universal` keeps the CLI from linking skills into the agent directories it detects on the machine. `deepwiki` is maintained by hand. `delete` is deliberately off in `rulesync.agents-skills.jsonc` (with it on, the orphan sweep also removes hand-written skills), so retiring a skill is manual: remove it from `.agents/skills/` (`bunx skills@latest remove <name>` for a CLI-installed one) and delete its mirrored copies by hand.
- Skill directories are left alone by every linter and formatter in this repository (Biome, Prettier, ShellCheck). The `skills` CLI records a hash of each third-party skill it installs, so any reformatting would make it look tampered with, and the mirrors rulesync writes must stay identical to their source. Hand-written skills such as `deepwiki` are not linted either.
- Shell scripts are linted with ShellCheck via `bun run lint:sh`, over the tracked shell scripts outside `skills/` directories, using the local `shellcheck` binary (see the README prerequisites); `.shellcheckrc` holds the repo-wide ShellCheck policy (bash dialect, enabled optional rules, disabled codes). Formatting goes through Prettier with `prettier-plugin-sh`, which embeds the shfmt engine — no host `shfmt` binary is needed — via `bun run format` / `bun run format:check`, with the shell policy (indent, `switchCaseIndent`, `spaceRedirects`, `binaryNextLine`) living in `.prettierrc`. The pre-commit hook runs ShellCheck on staged shell files, with the same exclusion; their formatting rides the same lint-staged Prettier task as every other Prettier-owned file.
- In shell scripts, prefer single quotes for literal strings without expansions; switch to double quotes as soon as the string contains a variable or command substitution (ShellCheck's SC2016 flags the mistake). prettier-plugin-sh preserves quote style, so this is an authoring convention enforced by review, not by tooling.
