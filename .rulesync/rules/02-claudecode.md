---
root: true
targets:
  - "claudecode"
---

## Claude Code specifics

`.claude/settings.json` is generated entirely from `.rulesync/permissions.jsonc` (permissions and the enabled `claude-md-management` plugin). When Claude Code offers to change it — enabling a plugin, adding a permission — mirror the change in `.rulesync/permissions.jsonc` instead, so every agent stays in step; Claude Code-only personal settings belong in `.claude/settings.local.json`, which rulesync does not manage.

Claude Code does not read `.agents/skills/`, so rulesync mirrors the skills installed there into `.claude/skills/`: treat that directory as generated in full. The same goes for `CLAUDE.md` — do not edit it in place even when a plugin or command offers to update it.
