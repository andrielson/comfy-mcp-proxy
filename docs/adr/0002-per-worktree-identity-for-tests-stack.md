# Per-worktree identity for the Tests stack

Each git worktree owns one Compose project name of the form
`comfy-mcp-proxy-tests-<8 lowercase hex>`, persisted as `COMPOSE_PROJECT_NAME` in the
git-ignored file `tests/.env`. On every run of the live **Container suite**,
`resolveComposeProject` (`tests/helpers/compose-project.ts`) reads `tests/.env` and
generates or self-heals the record whenever it is missing or malformed, while the Compose
driver (`tests/helpers/compose.ts`) passes `--project-name` explicitly on every
`docker compose` call. `tests/compose.yaml` declares no top-level `name:`, no
`container_name`, and no fixed `image:` tags on built services, so containers, volumes,
networks and built images all stay scoped to that worktree's project.

## Considered Options

- **A fixed project name** (or fixed `container_name` and `image:` tags in
  `tests/compose.yaml`): no state file to manage, but two concurrent runs in different
  worktrees sharing one Docker daemon — for example, a coding agent running tests in a
  worktree alongside an active run in another — collide and destroy each other's containers,
  volumes and images.
- **A random project name per run**: isolates parallel runs, but a run killed mid-flight
  (`SIGKILL`, dropped terminal, cancelled job) leaks its containers, named volumes and the
  multi-gigabyte CPU ComfyUI image with no way for the next run in the same worktree to find
  and tear them down. It also breaks ad-hoc debugging, because plain
  `docker compose --file tests/compose.yaml ...` commands would not know which ephemeral
  project name to inspect.
- **A hash of the worktree path**: deterministic without a state file, but breaks when a
  worktree is moved or mounted under a different path (host vs. container), can still
  collide when truncated, and never populates Compose's own project-directory `.env`, so
  manual `docker compose` commands would still require computing and passing
  `--project-name` by hand.

## Consequences

- **Crash recovery is automatic within a worktree.** `tests/.env` is an identity, not a
  lock: teardown (`docker compose ... down --volumes --remove-orphans`) removes containers,
  volumes and the internal network while leaving `tests/.env` intact. Every run starts with
  a defensive `down --volumes --remove-orphans` for the same project before building and
  bringing the **Tests stack** up, cleaning up whatever a killed predecessor left behind.
- **Manual `docker compose` commands aim at the right project.** Because `tests/.env` lives
  in the Compose project directory (`tests/`), Compose loads `COMPOSE_PROJECT_NAME`
  automatically when a contributor runs `docker compose --file tests/compose.yaml ps` or
  `logs` while investigating a failure.
- **An exported `COMPOSE_PROJECT_NAME` cannot hijack the suite.** Passing `--project-name`
  explicitly on every `docker compose` invocation overrides any `COMPOSE_PROJECT_NAME`
  exported in the caller's shell.
- **No Docker-global names in `tests/compose.yaml`.** Services rely on Compose's
  project-scoped naming, and `tests/helpers/compose.ts` discovers live container names,
  built image references, volumes and networks at run time via `docker compose ps --quiet`,
  `docker inspect`, and Compose labels — never by reconstructing names from conventions.
- **Ignored by both Git and Prettier.** `tests/.gitignore` keeps `tests/.env` untracked, and
  `.prettierignore` excludes `tests/.env*` because Prettier does not read nested
  `.gitignore` files and `prettier-plugin-sh` formats dotenv files by default.
- **Malformed records self-heal.** `resolveComposeProject` checks the exact
  `COMPOSE_PROJECT_NAME=comfy-mcp-proxy-tests-<8 lowercase hex>` shape and rewrites
  `tests/.env` if it is empty, edited, or corrupted (`tests/unit/compose-project.test.ts`
  guards this contract).
