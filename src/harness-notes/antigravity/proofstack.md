# Harness Notes: Antigravity

This bundle was built for Antigravity. These notes say how the harness-neutral rules in `SKILL.md` map onto Antigravity, and what Antigravity does not have.

- **Launching roles:** use `invoke_subagent` with `TypeName` set to `lawgiver`, `worker-lite` or `formal-auditor`, and `Role` set to the task id. The `antigravity` preset runs `lawgiver` and `formal-auditor` on `inherit` (the coordinator's model) and `worker-lite` on `flash`. When the doctor's table gives a launch model for a role, pass it as `Model` on that role's launches.
- **Arena mode is not available:** it needs isolated workspaces for the competing workers, and Antigravity has no per-subagent worktree. Use the `feature`, `bugfix` or `refactor` playbook instead.
- **No guard hook:** nothing blocks the coordinator at runtime. Follow the scope rules in `SKILL.md`, and check them after the run with `/telemetry`. Still end the run with `doctor.mjs --end-run`.
- **Turn limits:** Antigravity does not enforce `maxTurns`. The `worker-lite` loop is still capped at 3 gate attempts by the brief.
- **Paths:** the doctor is `<bundle root>/scripts/doctor.mjs`. If it reports `OK_HARNESS_NOT_DETECTED`, run it again with `--harness antigravity`.
