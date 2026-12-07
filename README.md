# comfy-mcp-proxy

_Exposes [comfy-mcp](https://github.com/Comfy-Org/comfy-mcp) over HTTP via [mcp-proxy](https://github.com/sparfenyuk/mcp-proxy), always driving an external ComfyUI._

## What this is

[comfy-mcp](https://github.com/Comfy-Org/comfy-mcp) is ComfyUI's MCP server — but it speaks
stdio, so only a client in the same process tree can reach it. MCP clients living elsewhere
(another host, another container, a CI runner) want HTTP.
[mcp-proxy](https://github.com/sparfenyuk/mcp-proxy) bridges stdio and HTTP; this image
packages that bridge with working defaults.

The image is **transport glue, not a ComfyUI host**:

- **No ComfyUI inside.** It always talks to a ComfyUI you provide — by default the one on
  `127.0.0.1:8188` of the network it runs in (see [Connecting to ComfyUI](#connecting-to-comfyui)).
- **Protected by an access token.** With `MCP_PROXY_AUTH_TOKEN` set, every request must carry
  it. The image has no other authentication.
- Inside the image: comfy-mcp, the ComfyUI CLI (`comfy-cli`) it drives ComfyUI through, and
  mcp-proxy — each pinned to an exact version that `docker inspect` can audit (see
  [Releases](#releases)).
- `docker run <image> …` arguments, or a Compose `command:`, replace the default command
  wholesale (see [Configuration](#configuration)).

comfy-mcp is a thin wrapper over the ComfyUI CLI, and that shapes what the image can do. Its
run and queue tools talk to ComfyUI over HTTP and follow the address you configure. The tools
that manage files — models, custom nodes, `launch_comfyui` — act on the container they run in,
not on a ComfyUI elsewhere.

## Quick start (shared network)

Save this as a `compose.yaml`, export `MCP_PROXY_AUTH_TOKEN` in your shell (or put it in a
`.env` file next to it), then `docker compose up --detach`. The snippet lives here only: the
repository deliberately ships no example `compose.yaml`.

```yaml
services:
  comfyui:
    image: your-comfyui-image # the ComfyUI image of your choice
    ports:
      # Declare ports on comfyui: it owns the network namespace the proxy shares.
      - target: 8000 # the proxy's HTTP surface
        published: "8000"

  comfy-mcp:
    image: ghcr.io/andrielson/comfy-mcp-proxy:v0.2.0
    network_mode: "service:comfyui" # shares comfyui's network namespace
    init: true
    environment:
      MCP_PROXY_AUTH_TOKEN: ${MCP_PROXY_AUTH_TOKEN}
```

Check that it is up, then connect:

```bash
curl --silent --output /dev/null --write-out '%{http_code}\n' \
  --header "Authorization: Bearer ${MCP_PROXY_AUTH_TOKEN}" \
  http://localhost:8000/healthz # 204
```

Point your MCP client at `http://localhost:8000/mcp` (Streamable HTTP; legacy clients use
`http://localhost:8000/sse`) with the header `Authorization: Bearer <token>`.

Two things to know before going further:

- **Without the token variable the proxy serves anyone who reaches the port.** Set it
  whenever the port leaves your machine.
- **A client that connects under any other name than localhost is refused** until you allow
  that name (see [The Host check](#the-host-check)).

## Connecting to ComfyUI

Two ways to place the proxy next to your ComfyUI. The container suite exercises both, with
ComfyUI absent: comfy-mcp only connects to it when a tool needs it.

### Shared network (supported)

`network_mode: "service:comfyui"` on the proxy. It shares ComfyUI's network namespace, so
ComfyUI sits on the proxy's loopback and the image's default address already fits: nothing to
configure. This is the topology the [quick start](#quick-start-shared-network) uses. One
detail to remember: every published port is declared on the `comfyui` service, the
namespace's owner — Compose ignores `ports` on a service that shares another's namespace.

### Separate services

Two services on one Docker network. The proxy is then reachable under its service name, which
the default command does not allow, and ComfyUI needs its address passed in:

```yaml
services:
  comfyui:
    image: your-comfyui-image

  comfy-mcp:
    image: ghcr.io/andrielson/comfy-mcp-proxy:v0.2.0
    init: true
    command:
      [
        --allowed-host=comfy-mcp:8000,
        --host=0.0.0.0,
        --port=8000,
        --pass-environment,
        --,
        comfy-mcp,
      ]
    environment:
      MCP_PROXY_AUTH_TOKEN: ${MCP_PROXY_AUTH_TOKEN}
      COMFYUI_URL: http://comfyui:8188
    ports:
      - target: 8000
        published: "8000"
```

`COMFYUI_URL` points the run and queue tools at `comfyui`. The proxy accepts the service
name only because `--allowed-host` names it.

### Telling the tools where ComfyUI is

Environment variables, reaching comfy-mcp because the default command passes
`--pass-environment` — keep that flag when you replace the command:

- `COMFYUI_URL` — a full URL such as `http://comfyui:8188` (the `http` scheme, a bare
  `host:port`, no path). It wins over everything else.
- `COMFYUI_HOST` and `COMFYUI_PORT` (default `8188`) — the same, in two parts.
- `COMFY_LOCAL_URL` — for a ComfyUI that is local but not on the default port. The ComfyUI
  CLI reads this one itself.

Upstream's own caveat, worth knowing: with a ComfyUI elsewhere configured, `system_stats`,
`free_memory` and `download_model` keep acting on the local install, and `download_model`
fails outright unless this machine's models directory is the remote one
(`COMFY_MCP_REMOTE_SHARED_MODELS=1`).

## Configuration

| What                 | How                                            | Default                                                      |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| Access token         | `MCP_PROXY_AUTH_TOKEN` environment variable    | unset: no authentication                                     |
| ComfyUI address      | `COMFYUI_URL`, `COMFYUI_HOST` + `COMFYUI_PORT` | `http://127.0.0.1:8188`                                      |
| Trusted client hosts | `--allowed-host=<host>:<port>` (repeatable)    | `localhost`, `127.0.0.1` and `[::1]`                         |
| Proxy flags          | `docker run <image> …` or a Compose `command:` | `--host=0.0.0.0 --port=8000 --pass-environment -- comfy-mcp` |

Which flags each program accepts is each upstream's own documentation (see
[Context sources](#context-sources)).

**The access token goes through the environment, never into `command:`.** mcp-proxy also
accepts `--auth-bearer-token`, and recommends the variable for the same reason: process
arguments are readable by anything that can list processes.

**A Compose `command:` replaces the default command wholesale.** It must carry the proxy's
flags and the server after `--`, as the separate-services snippet above does.

## HTTP surface

One port (`8000` by default) serves everything:

| Endpoint   | Method | Purpose                                                           |
| ---------- | ------ | ----------------------------------------------------------------- |
| `/mcp`     | POST   | Streamable HTTP — point modern clients here                       |
| `/sse`     | GET    | Legacy HTTP+SSE — its first event names the message endpoint      |
| `/healthz` | GET    | Liveness (`204`) — requires the access token like everything else |

**Sessions are stateful by default.** The `initialize` reply carries an `mcp-session-id`
header; every later request of the session echoes it back. A minimal session with curl:

```bash
# 1) initialize — the response headers carry mcp-session-id
curl --silent --dump-header - http://localhost:8000/mcp \
  --header "Authorization: Bearer ${MCP_PROXY_AUTH_TOKEN}" \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0.0.0"}}}'

# 2) notifications/initialized — completes the handshake (answers 202)
curl --silent --output /dev/null http://localhost:8000/mcp \
  --header "Authorization: Bearer ${MCP_PROXY_AUTH_TOKEN}" \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --header 'mcp-session-id: SESSION_ID' \
  --data '{"jsonrpc":"2.0","method":"notifications/initialized"}'

# 3) list the tools
curl --silent http://localhost:8000/mcp \
  --header "Authorization: Bearer ${MCP_PROXY_AUTH_TOKEN}" \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --header 'mcp-session-id: SESSION_ID' \
  --data '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'

# 4) end the session
curl --silent --request DELETE http://localhost:8000/mcp \
  --header "Authorization: Bearer ${MCP_PROXY_AUTH_TOKEN}" \
  --header 'mcp-session-id: SESSION_ID'
```

### The Host check

The proxy refuses any request whose `Host` header it was not told to trust — `421 Invalid
Host header`, before the access token is even looked at. It is mcp-proxy's DNS-rebinding
protection. On its own, it trusts `localhost`, `127.0.0.1` and `[::1]`; any other name needs
an entry that matches the header as the client sends it:

- `--allowed-host=comfy-mcp:8000` — that host and port, exactly;
- `--allowed-host=comfy-mcp.example.com:*` — that host on any port.

An entry without a port (`--allowed-host=comfy-mcp`) does not match a header that carries
one. A reverse proxy in front of the image changes nothing here: the proxy sees the name the
client asked for.

## Testing

One command runs everything:

```bash
bun test
```

Two suites:

- **Unit** (`tests/unit/`) — the Dockerfile readers, the Renovate guard, the release script's
  contract and the commitlint gate; no Docker, under a second.
- **Container** (`tests/container/`) — the image's contract, built from `src/Dockerfile` and
  run with Docker: the CLI tools and their versions, the HTTP surface and a real MCP session,
  in both topologies. No expected value is written twice: every version comes from the
  Dockerfile.

No Docker on the machine? The container suite skips with a visible notice instead of failing
the run. In CI the same situation is a failure: a wedged daemon must not leave a required
check green with everything skipped. The HTTP checks run from a throwaway container inside the
server's own network, so the suite publishes no port and works wherever the Docker daemon
lives. A session against a live ComfyUI is not covered yet.

## Development

### Prerequisites

- **Bun** (1.4+) — runs the scripts, the test suites and the git hooks.
- **ShellCheck** (0.10+) — shell linting (`lint:sh` and the pre-commit gate). Shell
  _formatting_ needs no host binary: it goes through Prettier and `prettier-plugin-sh`.
- **Docker** — only for the container suite (see [Testing](#testing)); everything else stays
  green without it.

`bun install` also activates the git hooks (Husky): `pre-commit` runs the staged fixers, then
ShellCheck, the agent configuration check, the full type check and the unit suite;
`post-checkout` and `post-merge` refresh `node_modules`. Escape hatches: `git commit
--no-verify` skips the hook once, `HUSKY=0` disables Husky entirely.

### Commands

| Command                    | What it does                                                            |
| -------------------------- | ----------------------------------------------------------------------- |
| `bun install`              | Install dependencies (and activate the git hooks)                       |
| `bun test`                 | Run both suites (the container suite skips visibly without Docker)      |
| `bun test tests/unit`      | Run the unit suite alone                                                |
| `bun test tests/container` | Run the container suite alone (builds the image)                        |
| `bun run lint`             | Biome check (TS family)                                                 |
| `bun run lint:fix`         | Biome check with auto-fix                                               |
| `bun run lint:sh`          | ShellCheck over the tracked shell scripts                               |
| `bun run format`           | Prettier write (markdown, YAML, shell, Dockerfile)                      |
| `bun run format:check`     | Prettier check, no changes applied                                      |
| `bun run typecheck`        | `tsc --noEmit`                                                          |
| `bun run agents:generate`  | Regenerate the per-agent files from `.rulesync/`, and mirror the skills |
| `bun run agents:check`     | Fail when the generated agent files are out of date                     |

Formatting ownership is split and strict — Biome owns the TS family, Prettier owns
markdown/YAML/shell/Dockerfile, and they never touch the same file. CI runs the same gates on
every pull request (the unit suite in the Hygiene job, the container suite in the Test suite
job) and again on every push to `main`.

## Releases

Nobody bumps versions by hand. Conventional commits drive
[semantic-release](https://github.com/semantic-release/semantic-release): a push to `main`
decides the next version, publishes `ghcr.io/andrielson/comfy-mcp-proxy` as `vX.Y.Z` and
`latest` on GHCR, pushes the git tag `vX.Y.Z`, and opens the GitHub release (release notes
live there — there is no CHANGELOG file). Pull request titles are commitlint-checked in CI,
because squash merges make the title the commit that semantic-release reads. The reasoning is
recorded in [docs/adr/](docs/adr/).

The git tag is the **publication record**: it lands only after the image push succeeded, so a
tag's presence means that version was published. The one exception is the hand-made seed tag
`v0.1.0`, which anchors the version series and has no image behind it.

Pinned upstream versions (the base image, comfy-cli, comfy-mcp, mcp-proxy) live in the
Dockerfile `ARG`s and surface as OCI labels — `docker inspect` on any published tag audits
exactly what it contains. There is deliberately **no versions table** in this README: a table
would drift; the labels cannot.

The image is published for `linux/amd64` only.

One-time setup note for forks: the first push creates the GHCR package as private — flip it to
public once (package page → Settings → Danger Zone → Change visibility) if anonymous pulls
should work.

## Dependency updates

[Renovate](https://docs.renovatebot.com/), configured in `renovate.json`, opens a pull request
for every version this repository carries:

- **npm** — the devDependencies, the Bun of `packageManager`, and lock file maintenance.
- **The image's pins** — the base image through Renovate's Dockerfile support, and the three
  CLI tools through rules keyed on their `ARG`s. A bump of a pin is typed `fix`, so merging it
  publishes a patch release.
- **GitHub Actions** — pinned by commit SHA; Renovate keeps the digests current.
- **The tooling pinned in the workflow** — semantic-release, its Node and ShellCheck. It never
  runs on a pull request, so its bumps are merged by hand.

Minor, patch and lock file updates merge themselves once CI is green; majors and the tooling
above wait for a manual merge. `comfy-cli` and `comfy-mcp` travel in one pull request when
both have an update. The Python line of the base image tag is the one pin Renovate leaves
alone: it is bumped by hand. `tests/unit/renovate-config.test.ts` fails when a version pin
and the rules that must cover it drift apart.

The Mend-hosted Renovate app has to be installed on the repository for any of this to run;
job logs are on the [Mend Developer Portal](https://developer.mend.io).

## Context sources

- **Using the image** — the upstreams:
  [Comfy-Org/comfy-mcp](https://github.com/Comfy-Org/comfy-mcp) (the MCP tools, and the
  variables that tell them where ComfyUI is) and
  [sparfenyuk/mcp-proxy](https://github.com/sparfenyuk/mcp-proxy) (the transports and every
  flag of the default command).
- **Contributing** — [GLOSSARY.md](GLOSSARY.md) (the vocabulary this repository uses) and
  [docs/adr/](docs/adr/) (decisions of record).
- **Coding agents** — start at [AGENTS.md](AGENTS.md) (`CLAUDE.md` in Claude Code) and
  [docs/agents/](docs/agents/).
