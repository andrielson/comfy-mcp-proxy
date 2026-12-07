// HTTP probes run from a throwaway container built from the image under test,
// inside the server's own Docker network — never from the host. Published
// ports are out on purpose: they land on the Docker host's loopback, which the
// test process cannot reach when it runs somewhere else (another container, a
// remote daemon), and publishing a token-protected server is one more thing
// to leak. The probe talks only to the server the suite itself started.
import { docker } from './docker.ts'
import type { ProbeTarget } from './topologies.ts'

export interface ProbeRequest {
  method: 'GET' | 'POST' | 'DELETE'
  url: string
  headers?: Record<string, string>
  body?: string
  // For an endless stream (an SSE endpoint): how many body lines to read
  // before stopping. Unset reads the whole body.
  readLines?: number
  timeoutMs?: number
}

export interface ProbeResponse {
  status: number
  // Header names in lowercase; the first value wins when a header repeats.
  headers: Record<string, string>
  body: string
}

// The client, in the image's own Python: one request, one JSON line out. The
// target host is checked before anything is sent, against the host the suite
// declared for this server.
const probeSource = `
import http.client
import json
import os
import sys
from urllib.parse import urlsplit

request = json.loads(os.environ["PROBE_REQUEST"])
target = urlsplit(request["url"])
if target.scheme != "http" or target.hostname != os.environ["PROBE_EXPECTED_HOST"]:
    sys.exit("probe: refusing a target other than the expected http host")
connection = http.client.HTTPConnection(
    target.hostname, target.port or 80, timeout=request.get("timeoutMs", 10000) / 1000
)
path = target.path or "/"
if target.query:
    path = path + "?" + target.query
body = request.get("body")
connection.request(
    request["method"],
    path,
    body=body.encode("utf-8") if body is not None else None,
    headers=request.get("headers", {}),
)
response = connection.getresponse()
lines = request.get("readLines")
if lines is None:
    data = response.read()
else:
    data = b"".join(response.readline() for _ in range(lines))
print(
    json.dumps(
        {
            "status": response.status,
            "headers": {name.lower(): value for name, value in response.getheaders()},
            "body": data.decode("utf-8", "replace"),
        }
    )
)
`

export const probe = async (target: ProbeTarget, image: string, request: ProbeRequest): Promise<ProbeResponse> => {
  const output = await docker(
    'run',
    '--rm',
    ...target.clientNetworkArguments,
    '--entrypoint',
    'python3',
    '--env',
    `PROBE_REQUEST=${JSON.stringify(request)}`,
    '--env',
    `PROBE_EXPECTED_HOST=${target.host}`,
    image,
    '-c',
    probeSource,
  )
  const parsed: unknown = JSON.parse(output)
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('the HTTP probe printed something other than a JSON object')
  }
  const { status, headers, body } = parsed as ProbeResponse
  return { status, headers, body }
}
