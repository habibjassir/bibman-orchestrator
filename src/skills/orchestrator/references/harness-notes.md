# Harness Notes

The rules in `SKILL.md` are harness-neutral. Each harness bundle (Claude Code, Antigravity) replaces this file with notes for its own harness: how to launch roles, whether isolated worktrees and a guard hook exist, and where the doctor lives.

This copy ships with the source tree and the `.agents/` bundle, which can run in several harnesses:

- **Launching roles:** use your harness's subagent mechanism with the role names from `.agents/roles.json`. If the harness has no subagents, run the phases in a single thread as `SKILL.md` describes; do not substitute built-in agents.
- **Isolated worktrees:** use them only if the harness provides them. A worktree must start from the branch this run works on; if it starts elsewhere, sync it first (see `references/coordination-patterns.md`). Without them, every wave runs in the shared tree with disjoint `Owned Files`.
- **Guard hook:** none in this bundle. The scope rules are enforced only by following them; check them afterwards with `/telemetry`.
- **Doctor:** `.agents/scripts/doctor.mjs`. When its role table gives a launch model for a role, pass it with your harness's per-launch model setting.
