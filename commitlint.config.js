// Commitlint checks pull request titles in the CI hygiene job (see
// .github/workflows/ci.yml): squash merges make the title the commit, and the
// commit is what semantic-release analyses, so a non-conventional title would
// silently release nothing
// (docs/adr/0001-conventional-commit-versioning-via-semantic-release.md).
// The conventional preset, unchanged; tests/unit/commitlint.test.ts certifies it.
module.exports = {
  extends: ['@commitlint/config-conventional'],
}
