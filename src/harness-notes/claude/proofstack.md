# Harness Notes: Claude Code

This bundle was built for Claude Code. These notes say how the harness-neutral rules in `SKILL.md` map onto Claude Code.

- **Launching roles:** use the `Agent` tool with `subagent_type: "bibman-orchestrator:lawgiver"`, `"bibman-orchestrator:worker-lite"` or `"bibman-orchestrator:formal-auditor"`. `worker-lite` runs on its declared low-tier model (Haiku); do not override it upward unless the doctor's table gives it a launch model, which you then pass as `model` on its `Agent` calls.
- **Arena mode:** launch the competing `worker-lite` agents with `isolation: "worktree"`. Claude Code creates those worktrees from the repository's default branch, so each brief starts by merging the run's branch with `ship.mjs merge-worktree` (see the orchestrator's `references/coordination-patterns.md`).
- **Turn limit:** A role that reaches its turn limit (`maxTurns` in its agent file, twice its step budget) stops without a report, and the notification says `stopped at its N-turn limit`. Send it one message with `SendMessage` to finish and report, then say in the final report that the unit was too large.
- **Run guard hook:** the doctor preflight with `--roles` starts a guard for this session, and `doctor.mjs --end-run` ends it. While it is active, it denies launches of roles the preflight did not declare, coordinator edits outside `.bibman/`, `git` or `gh` typed by the coordinator, and `worker-lite` edits outside the frozen manifest's `ownedFiles` or to its law files. It also sets each launch's `model` from the doctor's table.
- **Paths:** the doctor is `<bundle root>/scripts/doctor.mjs`, two folders above this skill's folder.
