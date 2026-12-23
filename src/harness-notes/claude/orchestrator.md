# Harness Notes: Claude Code

This bundle was built for Claude Code. These notes say how the harness-neutral rules in `SKILL.md` map onto Claude Code.

## Launching roles

- Launch every role with the `Agent` tool and `subagent_type: "bibman-orchestrator:<role>"`, for example `bibman-orchestrator:implementer`.
- Launch all units of a wave in one message: Claude Code runs them in parallel and notifies you as each one finishes. Wait for the notifications instead of polling.
- When the doctor's table gives a launch model for a role, pass it as `model` on every `Agent` call for that role. `model` takes `sonnet`, `opus`, `haiku` or `fable`; a full model id can only be set when the bundle is built (`bibman.config.json`).
- To escalate one launch to the high tier (security-sensitive or design-heavy units), pass `model` on that `Agent` call. Never escalate a whole role.
- Effort per role is set in the agent files (`effort`), not per launch. The doctor warns when `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` or `CLAUDE_CODE_SUBAGENT_EFFORT` can override the table.
- A subagent may deliver its report through a hand-back tool instead of plain text. Treat it the same.
- A role that reaches its turn limit (`maxTurns` in its agent file, twice its step budget) stops without a report, and the notification says `stopped at its N-turn limit`. Send it one message with `SendMessage` to finish and report, then say in the final report that the unit was too large.
- `explorer` and `verifier` skip the project's `CLAUDE.md` (`omitClaudeMd`): put every convention or command they need in the brief.

## Isolated worktrees

- `isolation: "worktree"` on an `Agent` call gives the subagent its own git worktree and branch.
- **Claude Code creates that worktree from the repository's default branch** (for example `main`), not from the branch this run works on. When the run is not on the default branch, the brief must start with the sync step in `references/coordination-patterns.md` (merge the run's branch into the worktree with `ship.mjs merge-worktree`). In a measured run, skipping it cost a whole wave.
- Merge each worktree branch back with `ship.mjs merge-worktree` and `"removeWorktree": true`.

## Run guard hook

- The bundle installs a `PreToolUse` hook. The doctor preflight with `--roles` starts a guard for this session, and `doctor.mjs --end-run` ends it. It also ends on its own after 12 hours. It covers commands run with the `Bash` and `PowerShell` tools.
- While it is active, it denies:
  - launching an agent type that is not one of the plugin's roles, or a role the preflight did not declare;
  - an `implementer` launch whose brief has no Owned Files list, written as in the Implementer Brief template;
  - an `implementer` edit outside the Owned Files of the run's briefs, and a `worker-lite` edit outside the frozen manifest's `ownedFiles` or to one of its law files;
  - coordinator edits outside `.bibman/`;
  - `git` or `gh` typed by the coordinator, including git chained to the preflight command.
- It also sets each launch's `model` from the doctor's table (`.bibman/models.resolved.json`). A launch without the table's model gets it, and a lower one is raised to it. A launch above it is kept, as the single-launch escalation. A role whose table model is `inherit` or a full model id launches without `model`.
- A denied call comes back as `PreToolUse:<Tool> hook error` with the reason: follow it instead of working around it.

## Paths

- The bundle root is the plugin folder that holds `skills/` and `scripts/`. The skill's base directory is `<bundle root>/skills/orchestrator`, so the doctor is `<bundle root>/scripts/doctor.mjs`.
- `skills/orchestrator/scripts/ship.mjs` and `repo-map.mjs` in `SKILL.md` are under the bundle root: run `node "<bundle root>/skills/orchestrator/scripts/<script>" …` from the project root, without `cd` into the bundle.
