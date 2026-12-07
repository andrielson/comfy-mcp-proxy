# Conventional-commit versioning via semantic-release

Versions are never bumped by hand, and no file in the repository carries one.
[semantic-release](https://github.com/semantic-release/semantic-release) derives each
version from the conventional-commit history on a push to `main` (`feat` → minor, `fix` →
patch, a breaking change → major) and publishes the GHCR image, the git tag and the GitHub
release, in that order. Floating tags alone would leave the Compose stacks that consume the
image without a stable reference to pin; tags made by hand would make "which version is
deployed" depend on someone remembering to tag.

## Considered Options

- **Floating tags only** (`latest`, a commit SHA): no release machinery, but nothing would
  say which pins of the CLI tools a given reference contains, and consumers would be left
  pinning digests.
- **Git tags by hand**: stable references, but a forgotten tag silently ships changed image
  content under an old name.

## Consequences

- **The release tooling stays out of the dependency tree.** semantic-release and
  `@semantic-release/exec` run in the release job from exact `npx --package` pins, on a Node
  the same job sets up: semantic-release 26 requires Node 26, and the runner image ships 24.
  `package.json` carries no `version`.
- **The image push runs in `prepare`, so the tag is the publication record.** semantic-release
  core's order is prepare → tag push → publish. Had the push lived in a publish command, a
  failed build would strand a tag whose version every later run skips forever. A run
  cancelled between the image push and the tag push leaves an orphan image for a version that
  is never tagged, which is why the workflow never cancels a run on `main`.
- **No release commits to `main`.** `@semantic-release/git` and `@semantic-release/npm` are
  deliberately absent: a release commit pushed straight to `main` would collide with the
  pull-request-only flow the ruleset enforces.
- **Squash merges, and commitlint-checked pull request titles.** The title becomes the commit,
  and a non-conventional title silently releases nothing.
- **A version pin bump must be typed `fix`.** Renovate's default `chore(deps)` prefix would
  merge a changed image and release nothing, so `renovate.json` types the pins that enter the
  image as `fix`: each bump is a patch release.
- **Release notes live in GitHub Releases.** There is no CHANGELOG file.
- **The series is anchored by the seed tag `v0.1.0`**, created by hand before the release job
  first runs; without it the first release would be 1.0.0.
