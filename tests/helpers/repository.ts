// Repository layout shared by the suites: every path is resolved from this
// file, so a suite behaves the same from any working directory.
import { join } from 'node:path'

export const repositoryRoot = join(import.meta.dir, '..', '..')

export const dockerfilePath = join(repositoryRoot, 'src', 'Dockerfile')

// The build context holds the Dockerfile and nothing else, which is why the
// repository needs no .dockerignore.
export const dockerfileContextDirectory = join(repositoryRoot, 'src')

export const renovateConfigPath = join(repositoryRoot, 'renovate.json')

export const workflowPath = join(repositoryRoot, '.github', 'workflows', 'ci.yml')

export const testsDirectory = join(repositoryRoot, 'tests')

export const testsComposePath = join(testsDirectory, 'compose.yaml')

export const testsEnvPath = join(testsDirectory, '.env')

export const comfyuiDockerfilePath = join(testsDirectory, 'Dockerfile.comfyui')

export const fileServerDirectory = join(testsDirectory, 'file-server')

export const fileServerDockerfilePath = join(fileServerDirectory, 'Dockerfile.file-server')

export const fileServerDummyPath = join(fileServerDirectory, 'dummy.safetensors')

// The API-format workflow fixtures the live Container suite copies into the
// Image containers with `docker cp` before running them through `run_workflow`.
export const workflowsDirectory = join(testsDirectory, 'workflows')

export const noModelWorkflowPath = join(workflowsDirectory, 'no-model.json')

export const taesdWorkflowPath = join(workflowsDirectory, 'taesd.json')
