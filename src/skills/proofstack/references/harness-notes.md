# Harness Notes

The rules in `SKILL.md` are harness-neutral. Each harness bundle (Claude Code, Antigravity) replaces this file with notes for its own harness.

This copy ships with the source tree and the `.agents/` bundle:

- **Launching roles:** use your harness's subagent mechanism with the role names from `.agents/roles.json`. Without subagents, follow the single-thread mode in `references/harness-adapters.md`.
- **Arena mode** needs isolated workspaces; skip it if the harness has none.
- **Guard hook:** none in this bundle. Check the scope rules afterwards with `/telemetry`.
- **Doctor:** `.agents/scripts/doctor.mjs`. When its role table gives a launch model for a role, pass it with your harness's per-launch model setting.
