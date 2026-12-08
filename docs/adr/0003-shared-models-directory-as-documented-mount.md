# Shared models directory as a documented mount point

Models downloaded through the **Image** reach **ComfyUI** through a documented mount point:
users mount ComfyUI's models directory at `/root/comfy/ComfyUI/models` inside the
**Image**'s container — the **Shared models directory** — leaving `src/Dockerfile`
unchanged. With no ComfyUI repository in the working directory and no explicit workspace
configured, the **ComfyUI CLI** falls back to `~/comfy/ComfyUI` without checking whether it
exists; because the **Image** runs as `root`, `download_model` (which restricts
`relative_path` to paths starting with `models`) writes under `/root/comfy/ComfyUI/models`.
Documenting that mount point in `README.md` and proving it live in the **Container suite**
fixes model sharing without coupling the **Image** to any specific ComfyUI deployment.

## Considered Options

- **Baking a symlink into the Image** (for example, linking `/root/comfy/ComfyUI/models` to
  `/basedir/models` in `src/Dockerfile` so deployments that mount `/basedir` share models
  without an explicit models mount):
  - **Opaque failure when unmounted.** Whenever no volume is mounted at the symlink target,
    the symlink dangles and `download_model` fails with an opaque `[Errno 17] File exists`
    when creating the destination path.
  - **Breaks `comfy install` in the default workspace.** Pre-populating
    `/root/comfy/ComfyUI` with a symlink interferes with the **ComfyUI CLI**'s own workspace
    layout if a user or tool invokes `comfy install` there.
  - **Couples a generic Image to one third-party image's layout.** `/basedir` is one
    ComfyUI image's convention (`mmartial/comfyui-nvidia-docker`); other ComfyUI images and
    custom setups keep models at `/ComfyUI/models`, `/models`, or a dedicated models volume.
  - **Requires a new Image release.** Users already running published tags of the **Image**
    would have to upgrade before model downloads reached ComfyUI.

## Consequences

- **Works with every already-published Image version.** Because `/root/comfy/ComfyUI/models`
  is already where the **ComfyUI CLI** writes by default, every published tag of
  `ghcr.io/andrielson/comfy-mcp-proxy` supports the **Shared models directory** immediately
  with no change to `src/Dockerfile` and no release.
- **Volume `subpath` scopes write access on combined base-directory volumes.** When ComfyUI
  keeps `models`, `input`, `output` and `user` together on one named volume, mounting that
  volume with Compose's long syntax `volume: { subpath: models }` exposes only `models` to
  the **Image**.
- **Volume initialization order matters.** Docker initializes an empty named volume — and an
  empty subpath directory — with the contents and ownership of the image's mount point.
  ComfyUI must initialize the volume (or `models/` must already exist with ComfyUI's
  ownership) before the **Image** mounts the subpath; otherwise Docker can initialize an
  empty mount point as `root:root`. In the **Tests stack**, `tests/Dockerfile.comfyui` bakes
  a populated `/basedir/models` owned by `1000:1000`, and each **Image** service waits on
  `depends_on: comfyui: condition: service_healthy`.
- **Missing mounts produce a false success in the Shared-network topology.** Without the
  mount, `download_model` writes into the **Image** container's own filesystem and still
  reports `completed`, while ComfyUI never sees the file. `README.md` documents this caveat
  explicitly so users recognize a missing mount instead of trusting a silent miss.
- **Named-service topology requires explicit opt-in.** When `COMFYUI_URL` or `COMFYUI_HOST`
  is set, the **ComfyUI MCP server** refuses `download_model` before writing anything unless
  `COMFY_MCP_REMOTE_SHARED_MODELS=1` is set to confirm that the models directory is shared
  with the remote **ComfyUI**. Both the refusal and the opt-in path are verified live in
  `tests/container/live.test.ts`.
- **Downloaded files are owned by `root:root` (`0644`).** Because the **Image** runs as
  `root`, downloaded model files are readable by an unprivileged ComfyUI (such as uid 1000)
  for loading in workflows, though ComfyUI cannot delete them. Download bookkeeping
  (`.comfy-downloads`) and job state remain in the **Image** container's own layer, outside
  the mounted models directory.
