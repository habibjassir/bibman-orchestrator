# Harness Notes: Antigravity

This bundle was built for Antigravity. These notes say how the harness-neutral rules in `SKILL.md` map onto Antigravity, and what Antigravity does not have.

## Launching roles

- Launch every role with `invoke_subagent`:
  - `TypeName` is the role's exact name from the plugin's `agents/` folder, for example `implementer`;
  - `Role` is the work unit id and a short description, for example `WU-1 parser`;
  - `Model` is optional. Set it when the doctor's table gives a launch model for the role (on every launch of that role), or to escalate one launch to the high tier (security-sensitive or design-heavy units). Never escalate a whole role on your own.
- Antigravity launches a subagent per call. Launch the units of a wave together only if your Antigravity version runs subagents in parallel. Otherwise launch them one after another; their `Owned Files` are disjoint, so the order does not matter.

## Models

- The `antigravity` preset has no mid tier, so `implementer` and `reviewer` run on `inherit` (the coordinator's model) and `explorer` and `verifier` on `flash_lite`. Mid-tier savings from `SKILL.md` do not apply here unless a model is set for the tier or role: per run in `.bibman/models.json` or with `--models` (the doctor then gives a launch model), or when the bundle is built (`bibman.config.json`).
- Antigravity has no per-role effort setting; the doctor notes it when a role declares one.

## No isolated worktrees

- Antigravity has no per-subagent worktree. Every wave runs in the shared working tree, with strictly disjoint `Owned Files`.
- Skip the worktree sync step and `ship.mjs merge-worktree`. They are for harnesses with isolated worktrees.
- A unit that would need isolation (speculative refactors, overlapping build state) runs alone in its own wave.

## Run guard

- This bundle installs a `PreToolUse` hook (`hooks.json` -> `scripts/bibman-hook.mjs`) that acts from the doctor preflight until `doctor.mjs --end-run`.
- During a run it:
  - allows only the roles the doctor preflight declared (never a built-in agent type);
  - sets each launch's `Model` to the run's resolved table via `overwrite` (keeping a single escalation above it, and denying a launch that must drop `Model`);
  - blocks coordinator edits outside `.bibman/` and `git` or `gh` typed by the coordinator (subagents are told apart by `rootConversationId` and are not blocked).
- Antigravity does not pass a subagent's role name to hooks, so `implementer` Owned Files and `worker-lite` law-file checks remain enforced by the brief, the reviewer and the Proofstack gate rather than at edit time.
- End every run with `doctor.mjs --end-run` so the hook releases the session.

## Turn limits

- Antigravity does not enforce `maxTurns` from the role definitions. Keep briefs bounded, and ask subagents to stop with `BLOCKED` instead of looping.

## Sandboxed commands

- Antigravity may run commands in a sandbox without network access or your GitHub CLI settings. `ship.mjs push` and `pr` then return `REFUSED` with `not allowed by policy`, a `403`, or `Access is denied`. Run the **same** `ship.mjs` step again outside the sandbox (`BypassSandbox`), which asks for approval. Never replace it with `git` or `gh` typed by hand.
- `/telemetry` run inside the sandbox may not read the subagents' transcripts and then reports them as `UNVERIFIED_BY_HARNESS` with 0 tokens.

## Paths

- The bundle root is the plugin folder (for example `~/.gemini/config/plugins/bibman-orchestrator/`), which holds `skills/`, `agents/` and `scripts/`. The doctor is `<bundle root>/scripts/doctor.mjs`.
- `skills/orchestrator/scripts/ship.mjs` and `repo-map.mjs` in `SKILL.md` are under the bundle root: run `node "<bundle root>/skills/orchestrator/scripts/<script>" …` from the project root, without `cd` into the bundle.
- If the doctor reports `OK_HARNESS_NOT_DETECTED`, run it again with `--harness antigravity`.
