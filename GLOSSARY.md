# comfy-mcp-proxy

This context covers the Docker image this repository builds and publishes, the test
suites that certify it and its release flow. It does not cover the internals of the
third-party programs the image packages.

## Language

**Image**:
The Docker image this repository builds and publishes: a **ComfyUI MCP server** reachable
over HTTP.
_Avoid_: the proxy (when the image is what is meant), the container

**Base image**:
The third-party image (`astral/uv`) the **Image** is built from.
_Avoid_: parent image, upstream image

**Version pin**:
The exact version, declared in the Dockerfile, of a **CLI tool** or of the **Base image**
that goes into the **Image**.
_Avoid_: version, dependency

### Inside the Image

**CLI tool**:
Any of the three third-party programs installed in the **Image** as a command: the
**ComfyUI CLI**, the **ComfyUI MCP server** and the **MCP proxy**.
_Avoid_: tool (bare), binary, dependency

**ComfyUI CLI**:
The third-party program (`comfy-cli`) that manages a **ComfyUI** installation, and through
which the **ComfyUI MCP server** drives **ComfyUI**.
_Avoid_: comfy, the CLI

**ComfyUI MCP server**:
The third-party program (`comfy-mcp`) that exposes **ComfyUI** operations as **MCP tools**
and speaks MCP over stdio.
_Avoid_: backend, upstream server, the server

**MCP proxy**:
The third-party program (`mcp-proxy`) that exposes a stdio MCP server over HTTP and
enforces the **Access token**.
_Avoid_: bridge, gateway

**MCP tool**:
One operation that the **ComfyUI MCP server** advertises to MCP clients.
_Avoid_: tool (bare), function

**ComfyUI**:
The third-party application the **Image** gives MCP access to. It never runs inside the
**Image**.
_Avoid_: the app, the instance

**Access token**:
The shared secret an MCP client must present to the **MCP proxy** to reach the
**ComfyUI MCP server**. It is never a **ComfyUI** credential.
_Avoid_: key, password

### Tests

**Unit suite**:
The tests of parsing and helper logic, run by Bun alone with no Docker.
_Avoid_: script tests, white-box tests

**Container suite**:
The tests of the **Image**'s contract, run with Docker: the **CLI tools** and their
**Version pins**, the HTTP surface, and MCP sessions without and with a live **ComfyUI**
(the **Tests stack** provides the live one).
_Avoid_: integration suite, docker tests

**Tests stack**:
The throwaway Compose stack, declared under `tests/`, that stands the **Image** up next to
a live **ComfyUI** for the **Container suite**. It is never a deployment template.
_Avoid_: test compose, CI stack

### Topologies

The ways a user places the **Image** next to a **ComfyUI** container.

**Shared-network topology**:
The **Image** runs in the network namespace of a **ComfyUI** container, so **ComfyUI** is
reached at localhost.
_Avoid_: sidecar topology, netns mode

**Named-service topology**:
The **Image** and **ComfyUI** are separate services on one Docker network, so **ComfyUI**
is reached by its service name.
_Avoid_: bridge topology, separate containers

**Shared models directory**:
The **ComfyUI** models directory mounted into the **Image**'s container, through which
models downloaded by the **ComfyUI MCP server** reach **ComfyUI**.

### Releases

**Publication record**:
The git tag `v{version}`, pushed only after the **Image** push has succeeded. Its presence
means that **Image** version was published.
_Avoid_: release tag, version tag

**Seed tag**:
The manually created tag that anchors the version series before the first automated
release, and the one tag that has no **Image** behind it.
_Avoid_: initial tag, baseline tag
