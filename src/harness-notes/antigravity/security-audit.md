# Harness Notes: Antigravity

This bundle was built for Antigravity. These notes say how the harness-neutral rules in `SKILL.md` map onto Antigravity, and what Antigravity does not have.

- **Launching roles:** use `invoke_subagent` with `TypeName` set to `security-auditor` or `security-scout`, and `Role` set to the group or slice it covers. When the doctor's table gives a launch model for a role, pass it as `Model` on that role's launches. Launch the groups of a wave together only if your Antigravity version runs subagents in parallel; otherwise one after another, within the concurrency caps in `SKILL.md`.
- **Run guard:** this bundle installs a `PreToolUse` hook (`hooks.json` -> `scripts/bibman-hook.mjs`) from the doctor preflight until `doctor.mjs --end-run`. It enforces declared roles, launch models, and coordinator scope (writes only under `.bibman/`, no coordinator `git` or `gh`). End the run with `doctor.mjs --end-run`.
- **Turn limits:** Antigravity does not enforce `maxTurns`; the step budgets in `SKILL.md` are the only cap.
- **Paths:** the doctor is `<bundle root>/scripts/doctor.mjs`. If it reports `OK_HARNESS_NOT_DETECTED`, run it again with `--harness antigravity`.
