# Harness Notes: Claude Code

This bundle was built for Claude Code. These notes say how the harness-neutral rules in `SKILL.md` map onto Claude Code.

- **Launching roles:** use the `Agent` tool with `subagent_type: "bibman-orchestrator:security-auditor"` (closed-bundle judges, `--mode facts`) or `"bibman-orchestrator:security-scout"` (`--mode deep`). Launch the groups of a wave in one message; they run in parallel. When the doctor's table gives a launch model for a role, pass it as `model` on that role's `Agent` calls.
- **Turn limit:** A role that reaches its turn limit (`maxTurns` in its agent file, twice its step budget) stops without a report, and the notification says `stopped at its N-turn limit`. Send it one message with `SendMessage` to finish and report, then say in the final report that the unit was too large. `security-scout` skips the project's `CLAUDE.md` (`omitClaudeMd`): put what it needs in its brief.
- **Run guard hook:** the doctor preflight with `--roles` starts a guard for this session, and `doctor.mjs --end-run` ends it. While it is active, the coordinator cannot launch roles the preflight did not declare, edit outside `.bibman/` (where bundle requests and verdict files belong), or type `git` or `gh`. It also sets each launch's `model` from the doctor's table.
- **Paths:** the doctor is `<bundle root>/scripts/doctor.mjs`, two folders above this skill's folder.
