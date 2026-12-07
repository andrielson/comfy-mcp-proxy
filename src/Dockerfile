# syntax=docker/dockerfile:1
# Every upstream artifact is pinned to an exact version through a build ARG.
# *_VERSION pins a CLI tool or the uv release behind the base image tag, and
# UV_PYTHON_VERSION selects the Python line of that tag. Renovate keeps the
# tool pins and UV_VERSION current (renovate.json); UV_PYTHON_VERSION is bumped
# by hand, since the rest of the tag must stay identical for an update to
# apply. The pins surface as io.github.andrielson.* OCI labels below;
# org.opencontainers.image.version is left to the release pipeline to fill
# with the image's own version.
ARG UV_COMFY_CLI_VERSION=1.29.0
ARG UV_COMFY_MCP_VERSION=0.11.0
ARG UV_MCP_PROXY_VERSION=0.15.2
ARG UV_PYTHON_VERSION=3.15
ARG UV_VERSION=0.13.12

FROM astral/uv:${UV_VERSION}-python${UV_PYTHON_VERSION}-trixie-slim

# ARGs declared before FROM are out of scope inside the stage: redeclare the
# ones used below (each inherits the global declaration's default). These
# redeclarations carry no value, so the Dockerfile still has exactly one line
# per version pin.
ARG UV_COMFY_CLI_VERSION
ARG UV_COMFY_MCP_VERSION
ARG UV_MCP_PROXY_VERSION
ARG UV_PYTHON_VERSION
ARG UV_VERSION

LABEL io.github.andrielson.comfy-mcp-proxy.uv-version="${UV_VERSION}" \
  io.github.andrielson.comfy-mcp-proxy.python-version="${UV_PYTHON_VERSION}" \
  io.github.andrielson.comfy-mcp-proxy.comfy-cli-version="${UV_COMFY_CLI_VERSION}" \
  io.github.andrielson.comfy-mcp-proxy.comfy-mcp-version="${UV_COMFY_MCP_VERSION}" \
  io.github.andrielson.comfy-mcp-proxy.mcp-proxy-version="${UV_MCP_PROXY_VERSION}"

ENV GIT_PYTHON_REFRESH="quiet" \
  UV_COMPILE_BYTECODE=1 \
  UV_LINK_MODE="copy" \
  UV_MALWARE_CHECK=1 \
  UV_TORCH_BACKEND="cpu"

# Three isolated uv tool environments. comfy-mcp does not declare comfy-cli as
# a dependency: it shells out to the `comfy` executable at run time, which is
# why comfy-cli is installed next to it.
RUN --mount=type=cache,target=/root/.cache/uv \
  uv tool install comfy-cli==${UV_COMFY_CLI_VERSION} \
  && uv tool install comfy-mcp==${UV_COMFY_MCP_VERSION} \
  && uv tool install mcp-proxy==${UV_MCP_PROXY_VERSION}

# Arguments come from the operator: `docker run <image> ...` or a Compose
# `command:` replaces CMD wholesale. The access token reaches mcp-proxy through
# the MCP_PROXY_AUTH_TOKEN environment variable (mcp-proxy also takes
# --auth-bearer-token, and recommends the variable to keep it out of process
# arguments), and --pass-environment hands the environment to the server, so
# COMFYUI_URL and friends reach comfy-mcp the same way.
ENTRYPOINT ["mcp-proxy"]
CMD ["--host=0.0.0.0", "--port=8000", "--pass-environment", "--", "comfy-mcp"]
