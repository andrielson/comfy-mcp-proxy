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

comfy-mcp is a thin wrapper over the ComfyUI CLI, and that shapes what the Image can do. Its
run and queue tools talk to ComfyUI over HTTP and follow the address you configure. The tools
that manage files — models, custom nodes, `launch_comfyui` — act on the container they run in,
not on a ComfyUI elsewhere; to let `download_model` write where ComfyUI reads, mount a
[Shared models directory](#shared-models-directory).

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

Three things to know before going further:

- **Without the token variable the proxy serves anyone who reaches the port.** Set it
  whenever the port leaves your machine.
- **A client that connects under any other name than localhost is refused** until you allow
  that name (see [The Host check](#the-host-check)).
- **Models downloaded through `download_model` reach ComfyUI only if you mount ComfyUI's
  models directory into the Image at `/root/comfy/ComfyUI/models`** — the
  [Shared models directory](#shared-models-directory). Without that mount the download
  reports `completed` but never reaches ComfyUI.

## Connecting to ComfyUI

Two topologies place the Image next to your ComfyUI. The Container suite exercises both,
without and with a live ComfyUI.

### Shared-network topology

`network_mode: "service:comfyui"` on the Image's service. It shares ComfyUI's network
namespace, so ComfyUI sits on loopback and the Image's default address already fits: nothing
to configure. This is the topology the [quick start](#quick-start-shared-network) uses. One
detail to remember: every published port is declared on the `comfyui` service, the
namespace's owner — Compose ignores `ports` on a service that shares another's namespace.

### Named-service topology

Two services on one Docker network. The Image is then reachable under its service name, which
the default command does not allow, and ComfyUI needs its address passed in:

```yaml
services:
  comfyui:
    image: your-comfyui-image

  comfy-mcp:
    image: ghcr.io/andrielson/comfy-mcp-proxy:v0.2.0
    init: true
    command:
      - --allowed-host=comfy-mcp:8000
      - --host=0.0.0.0
      - --port=8000
      - --pass-environment
      - --
      - comfy-mcp
    environment:
      MCP_PROXY_AUTH_TOKEN: ${MCP_PROXY_AUTH_TOKEN}
      COMFYUI_URL: http://comfyui:8188
    ports:
      - target: 8000
        published: "8000"
```

`COMFYUI_URL` points the run and queue tools at `comfyui`. The MCP proxy accepts the service
name only because `--allowed-host` names it.

### Telling the tools where ComfyUI is

Environment variables, reaching comfy-mcp because the default command passes
`--pass-environment` — keep that flag when you replace the command:

- `COMFYUI_URL` — a full URL such as `http://comfyui:8188` (the `http` scheme, a bare
  `host:port`, no path). It wins over everything else.
- `COMFYUI_HOST` and `COMFYUI_PORT` (default `8188`) — the same, in two parts.
- `COMFY_LOCAL_URL` — for a ComfyUI that is local but not on the default port. The ComfyUI
  CLI reads this one itself.

Upstream's own caveat, worth knowing: once `COMFYUI_URL` or `COMFYUI_HOST` is set, only the
run, job and upload tools follow that remote address — tools such as `system_stats`,
`free_memory`, and `search_models` (with a folder) keep acting locally. `download_model`
always writes to `/root/comfy/ComfyUI/models` inside the Image's container, and in the
Named-service topology the ComfyUI MCP server refuses `download_model` outright until you
mount ComfyUI's models directory there and set `COMFY_MCP_REMOTE_SHARED_MODELS=1` (see
[Shared models directory](#shared-models-directory)).

### Shared models directory

To let models downloaded through `download_model` reach ComfyUI, mount ComfyUI's models
directory at `/root/comfy/ComfyUI/models` inside the Image's container. With no ComfyUI
repository in the working directory and no explicit workspace override, the ComfyUI CLI
falls back to `~/comfy/ComfyUI` — `/root/comfy/ComfyUI` inside the Image — and
`download_model` only accepts paths starting with `models`.

Because that path is already where the ComfyUI CLI writes by default, **this mount works
with every already-published version of the Image** — no Image change or upgrade is required
(see [docs/adr/0003-shared-models-directory-as-documented-mount.md](docs/adr/0003-shared-models-directory-as-documented-mount.md)).

Two caveats to keep in mind:

- **Without this mount, `download_model` reports a false success.** In the Shared-network
  topology, `download_model` writes into the Image container's own filesystem and still
  returns `status: "completed"` even though the file never reaches ComfyUI and never shows
  up in ComfyUI's model lists.
- **In the Named-service topology, `download_model` is refused unless
  `COMFY_MCP_REMOTE_SHARED_MODELS=1` is set.** Whenever `COMFYUI_URL` or `COMFYUI_HOST` is
  present, the ComfyUI MCP server treats ComfyUI as remote and refuses `download_model`
  before writing anything, because writing to a local directory cannot reach a remote
  ComfyUI unless both containers share storage. Set `COMFY_MCP_REMOTE_SHARED_MODELS=1` only
  when `/root/comfy/ComfyUI/models` is mounted to ComfyUI's models directory.

When ComfyUI stores its full base directory (`models`, `input`, `output`, `user`) on a
single named volume, use Compose's long volume syntax with `subpath: models` so the Image
gets write access to `models` alone. If your ComfyUI uses a dedicated models volume (or bind
mount), omit the `volume` / `subpath` block and mount it directly at
`/root/comfy/ComfyUI/models`.

Shared-network topology:

```yaml
services:
  comfyui:
    image: your-comfyui-image
    ports:
      - target: 8000
        published: "8000"
    volumes:
      - type: volume
        source: comfyui-basedir
        target: /basedir

  comfy-mcp:
    image: ghcr.io/andrielson/comfy-mcp-proxy:v0.2.0
    network_mode: "service:comfyui"
    init: true
    depends_on:
      comfyui:
        condition: service_healthy
    environment:
      MCP_PROXY_AUTH_TOKEN: ${MCP_PROXY_AUTH_TOKEN}
    volumes:
      - type: volume
        source: comfyui-basedir
        target: /root/comfy/ComfyUI/models
        volume:
          subpath: models

volumes:
  comfyui-basedir:
```

Named-service topology:

```yaml
services:
  comfyui:
    image: your-comfyui-image
    volumes:
      - type: volume
        source: comfyui-basedir
        target: /basedir

  comfy-mcp:
    image: ghcr.io/andrielson/comfy-mcp-proxy:v0.2.0
    init: true
    depends_on:
      comfyui:
        condition: service_healthy
    command:
      - --allowed-host=comfy-mcp:8000
      - --host=0.0.0.0
      - --port=8000
      - --pass-environment
      - --
      - comfy-mcp
    environment:
      MCP_PROXY_AUTH_TOKEN: ${MCP_PROXY_AUTH_TOKEN}
      COMFYUI_URL: http://comfyui:8188
      COMFY_MCP_REMOTE_SHARED_MODELS: "1"
    ports:
      - target: 8000
        published: "8000"
    volumes:
      - type: volume
        source: comfyui-basedir
        target: /root/comfy/ComfyUI/models
        volume:
          subpath: models

volumes:
  comfyui-basedir:
```

When starting from an empty named volume, let ComfyUI initialize the volume first
(`depends_on` with `condition: service_healthy`, or ensure `models/` already exists with
ComfyUI's ownership) before the Image mounts `subpath: models`, so Docker does not
initialize an empty mount point as root-owned. Models written by `download_model` land
`root:root` mode `0644`, which an unprivileged ComfyUI (such as uid 1000) can list and load
without restarting.

## Configuration

| What                 | How                                            | Default                                                      |
| -------------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| Access token         | `MCP_PROXY_AUTH_TOKEN` environment variable    | unset: no authentication                                     |
| ComfyUI address      | `COMFYUI_URL`, `COMFYUI_HOST` + `COMFYUI_PORT` | `http://127.0.0.1:8188`                                      |
| Remote shared models | `COMFY_MCP_REMOTE_SHARED_MODELS` (`1`)         | unset: `download_model` refused when ComfyUI is remote       |
| Trusted client hosts | `--allowed-host=<host>:<port>` (repeatable)    | `localhost`, `127.0.0.1` and `[::1]`                         |
| Proxy flags          | `docker run <image> …` or a Compose `command:` | `--host=0.0.0.0 --port=8000 --pass-environment -- comfy-mcp` |

Which flags each program accepts is each upstream's own documentation (see
[Context sources](#context-sources)).

**The access token goes through the environment, never into `command:`.** mcp-proxy also
accepts `--auth-bearer-token`, and recommends the variable for the same reason: process
arguments are readable by anything that can list processes.

**A Compose `command:` replaces the default command wholesale.** It must carry the proxy's
flags and the server after `--`, as the Named-service topology snippet above does.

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

- **Unit** (`tests/unit/`) — the Dockerfile readers, the Renovate guard, the Compose
  project-name helper, the release script's contract and the commitlint gate; no Docker,
  under a second.
- **Container** (`tests/container/`) — the Image's contract, run with Docker: the CLI tools
  and their versions, the HTTP surface, and real MCP sessions in both topologies — without a
  live ComfyUI (`image.test.ts`) and against one (`live.test.ts`). No expected value is
  written twice: every version comes from the Dockerfiles.

The live half runs against a real CPU-only ComfyUI brought up by the [Tests
stack](GLOSSARY.md) (`tests/compose.yaml`): a throwaway Compose project — a pinned ComfyUI,
a static file server, and three Image services — used only by the Container suite, never a
deployment template. Through the MCP tools themselves it proves that a model downloaded with
`download_model` lands in the [Shared models directory](#shared-models-directory) and is
listed and loaded by ComfyUI without a restart, that `run_workflow` completes and its output
comes back through `fetch_outputs`, and that `download_model` is refused outside `models/`
and in the Named-service topology without `COMFY_MCP_REMOTE_SHARED_MODELS=1`. It also pins
the stack's own invariants: ComfyUI healthy as uid 1000, an internal network, and no
published ports.

What stays out of scope: GPU or CUDA, ComfyUI-Manager and custom nodes, the lifecycle
(`launch_comfyui`) and template/gallery tools, the UI-export workflow format, asserting
upstream limitations (such as `system_stats` or `search_models` not following a remote
ComfyUI), and ComfyUI's HTTP API as a contract — the suite asserts only what an MCP client
observes through the Image.

No Docker (or no Compose plugin) on the machine? The Container suite skips with a visible
notice instead of failing the run. In CI the same situation is a failure: a wedged daemon
must not leave a required check green with everything skipped. The HTTP checks run from a
throwaway container inside the server's own network, test assets travel through build
contexts and client-side `docker cp` (never repository bind mounts), and Access tokens are
generated at run time and passed through the environment — so the suite publishes no port
and works wherever the Docker daemon lives, including from inside another container. Each
worktree gets its own Tests stack identity in the git-ignored `tests/.env` (see
[docs/adr/0002-per-worktree-identity-for-tests-stack.md](docs/adr/0002-per-worktree-identity-for-tests-stack.md)).

## Development

### Prerequisites

- **Bun** (1.4+) — runs the scripts, the test suites and the git hooks.
- **ShellCheck** (0.10+) — shell linting (`lint:sh` and the pre-commit gate). Shell
  _formatting_ needs no host binary: it goes through Prettier and `prettier-plugin-sh`.
- **Docker** with the **Compose plugin** — only for the Container suite (see
  [Testing](#testing)) and `lint:compose`; everything else stays green without them.

`bun install` also activates the git hooks (Husky): `pre-commit` runs the staged fixers, then
ShellCheck, Compose validation (when a Compose file is staged), the agent configuration
check, the full type check and the Unit suite; `post-checkout` and `post-merge` refresh
`node_modules`. Escape hatches: `git commit --no-verify` skips the hook once, `HUSKY=0`
disables Husky entirely.

### Commands

| Command                    | What it does                                                            |
| -------------------------- | ----------------------------------------------------------------------- |
| `bun install`              | Install dependencies (and activate the git hooks)                       |
| `bun test`                 | Run both suites (the Container suite skips visibly without Docker)      |
| `bun test tests/unit`      | Run the Unit suite alone                                                |
| `bun test tests/container` | Run the Container suite alone (builds the Image and the Tests stack)    |
| `bun run lint`             | Biome check (TS family)                                                 |
| `bun run lint:fix`         | Biome check with auto-fix                                               |
| `bun run lint:sh`          | ShellCheck over the tracked shell scripts                               |
| `bun run lint:compose`     | Validate the Tests stack's Compose file (`docker compose config`)       |
| `bun run format`           | Prettier write (markdown, YAML, shell, Dockerfile)                      |
| `bun run format:check`     | Prettier check, no changes applied                                      |
| `bun run typecheck`        | `tsc --noEmit`                                                          |
| `bun run agents:generate`  | Regenerate the per-agent files from `.rulesync/`, and mirror the skills |
| `bun run agents:check`     | Fail when the generated agent files are out of date                     |

To drive the Tests stack by hand — say, to inspect it after a failed live test — run plain
`docker compose` against `tests/compose.yaml`; Compose reads the worktree's
`COMPOSE_PROJECT_NAME` from `tests/.env` automatically:

```bash
docker compose --file tests/compose.yaml ps
docker compose --file tests/compose.yaml logs comfyui
```

Formatting ownership is split and strict — Biome owns the TS family, Prettier owns
markdown/YAML/shell/Dockerfile, and they never touch the same file. CI runs the same gates
on every pull request (the Unit suite and `lint:compose` in the Hygiene job, the Container
suite in the Test suite job) and again on every push to `main`.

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
- **The Image's Version pins** (`src/Dockerfile`) — the `astral/uv` Base image through
  Renovate's Dockerfile support, and the three CLI tools through regex rules keyed on their
  `ARG`s. A bump of an Image pin is typed `fix`, so merging it publishes a patch release.
- **The test-only Dockerfiles** (`tests/Dockerfile.comfyui` and
  `tests/file-server/Dockerfile.file-server`) — `Comfy-Org/ComfyUI` through a regex rule
  against `COMFYUI_VERSION` (`github-tags`), and the `astral/uv` and `nginx` base images
  through Renovate's Dockerfile support (`renovate.json` overrides `config:recommended`'s
  default `ignorePaths` so files under `tests/` are scanned while `node_modules` and other
  vendor directories stay ignored). Because `tests/Dockerfile.comfyui` shares
  `astral/uv` with `src/Dockerfile`, one `fix` pull request updates both together.
  `Comfy-Org/ComfyUI` and `nginx` never enter the published Image and stay out of `fix`
  typing, so merging them never triggers a release; `Comfy-Org/ComfyUI` bumps travel in a
  pull request of their own and automerge by squash across all update types once CI is green.
  The TAESD commit and SHA-256 checksums in `tests/file-server/Dockerfile.file-server` are
  hand-maintained constants rather than Version pins.
- **GitHub Actions** — pinned by commit SHA; Renovate keeps the digests current.
- **The tooling pinned in the workflow** — semantic-release, its Node and ShellCheck. It never
  runs on a pull request, so its bumps are merged by hand.

Minor, patch and lock file updates merge themselves once CI is green; majors (other than the
test-only `Comfy-Org/ComfyUI` pin) and the tooling above wait for a manual merge. `comfy-cli`
and `comfy-mcp` travel in one pull request when both have an update. `UV_PYTHON_VERSION`
(in both `src/Dockerfile` and `tests/Dockerfile.comfyui`, where ComfyUI stays on Python
3.12) is bumped by hand. `tests/unit/renovate-config.test.ts` fails when any Version pin
across the three Dockerfiles and the rules that must cover it drift apart.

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
