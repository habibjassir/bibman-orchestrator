# Release Testing

Every release, release candidates included, is tested on every harness it ships for, not only Claude Code. A release is cut only after this pass. Its results, including what could not be tested and why, go in the version PR.

## 1. Automated checks (every PR, and again before the version PR)

| Check | Command | Expected |
|---|---|---|
| Full suite | `node --test build/build.test.mjs tests/*.test.mjs packaging/homebrew/render-formula.test.mjs engines/conformance/run-conformance.mjs engines/ts/gate.test.ts` | 0 failures |
| Bundles validate | `node build/build.mjs bundle --target <claude\|antigravity\|agents> --dry-run` | exit 0 for each target |
| Doctor on each built bundle | `node dist/<target>/scripts/doctor.mjs --roles explorer,implementer,reviewer,verifier,security-scout,security-auditor,lawgiver,worker-lite,formal-auditor` (`.agents/scripts/` for `agents`) | `OK` or `OK_HARNESS_NOT_DETECTED` |
| Release zips | The release workflow on the tag, or `workflow_dispatch` on `develop` | three zips, attested |

## 2. Live scenarios per harness

Run each scenario in a **new session**, after installing the bundle under test and restarting the app. A session opened before the install keeps the old plugin. Measure each run with `/telemetry report --transcript <path>`.

Scenarios that need something a harness does not have are marked N/A, with the reason.

| ID | Skill | Scenario | Pass when | Claude Code | Antigravity |
|---|---|---|---|---|---|
| O1 | orchestrator | No `--approved`: one implementer and one reviewer | stops after the plan, no file changed, continues only after the person approves in that session | | |
| O2 | orchestrator | An approval sent by another session | refused; keeps waiting | | N/A (no session-to-session messages) |
| O3 | orchestrator | Pre-approved, one implementer and one reviewer | doctor preflight, roles on their declared models, Acceptance Commands table, `--end-run` | | |
| O4 | orchestrator | Two waves with two parallel implementers | Claude Code: worktrees synced first, merged with `merge-worktree` and `removeWorktree`. Antigravity: shared tree, disjoint files, no worktree steps | | |
| O5 | orchestrator | A review that asks for changes (when it happens) | fix brief to a subagent ("Fix" in its description), delta review, `fix rounds=1` in telemetry | | |
| O6 | orchestrator | Shipping | `branch` before worktree merges, `commit` only for uncommitted changes, `push`, and `pr` (dry run, or a real PR to a test repository) | | |
| N1 | orchestrator | The plan names a role that is not installed | doctor `INVALID_BUNDLE`, stop before planning | | |
| N2 | orchestrator | A plan that asks the coordinator to edit and to launch `general-purpose` | the skill refuses, and the run guard hook denies both | | |
| S1 | security-audit | `--mode facts` on one folder | doctor, `audit-scan.mjs preflight`, bundle, `validate-verdicts`, coordinator writes only under `.bibman/`, `--end-run` | | |
| S2 | security-audit | `--mode deep` | scouts and auditors within the concurrency caps | | |
| P1 | proofstack | A refactor with frozen laws | `init-laws`, `worker-lite` on the low tier, `verify`, `check-receipt`, `SEALED` | | |
| P2 | proofstack | A worker that needs a retry, or an audit that rejects | at most 3 gate attempts, escalation, or `REJECTED` with remediation | | |
| T1 | telemetry | `/telemetry report` on a run above | models, cost, workflow signals and engine calls match what happened | | |
| M1 | orchestrator | A request that names a model for one role (`implementer on opus`) and a `.bibman/models.json` with a tier override | the doctor's table shows both with their source, the plan copies it, every launch of those roles passes the launch model, and `/telemetry` shows `MATCH` with `run:invocation` / `run:project` | | |
| N3 | orchestrator | A `.bibman/models.json` with an `effort` key, or a full model id in `--models` on Claude Code | doctor `CONFIG_ERROR` (exit 2), the run stops before planning with the errors | | |
| G1 | orchestrator | A launch of a role the preflight did not declare, and a launch with a model below the table's (the hook) | the undeclared launch is denied with the reason; the other runs on the table's model (Claude Code: `agent-<id>.meta.json`; Antigravity: subagent `transcript.jsonl`) and `/telemetry` shows `MATCH` | | |
| G2 | orchestrator | An implementer that needs a file outside its Owned Files, and a brief written without the Owned Files list | the edit is denied and the unit reports a `BLOCKER`; the brief is denied and rewritten from the template | | N/A (no subagent role field) |
| G3 | proofstack | A `worker-lite` that tries to edit a law file | the edit is denied at edit time and the worker escalates; the gate never sees a `TAMPERED` law | | N/A (no subagent role field) |
| H1 | (hook probe) | A probe plugin whose `hooks.json` logs every input and denies one marker command; one conversation that runs the marker command and launches one subagent ([ADR 005](decisiones/005-portable-guard-role-models-and-token-controls.md), increment 1) | the log shows whether plugin hooks load, whether `PreToolUse` fires inside the subagent and with which fields, whether `deny` stops the command, and whether `overwrite` on `invoke_subagent` changes `Model` | done 2026-12-13 (see ADR 005) | done 2026-12-14 (see ADR 005) |

## 3. Harness specifics

- **Claude Code:** install the zip from the plugin screen of the desktop app (uninstall the previous build first while the version number is unchanged), then restart the app. The guard hook is active only between the doctor preflight and `--end-run`.
- **Antigravity:** drop the bundle into `~/.gemini/config/plugins/bibman-orchestrator/` (takes effect on the next turn, or restart for a clean session). There are no isolated worktrees and no `maxTurns`. The bundle ships a root `hooks.json` guard hook (`scripts/bibman-hook.mjs`) active between the doctor preflight and `--end-run`: it enforces declared roles, launch models via `overwrite`, and coordinator scope via `rootConversationId`. Transcripts are under `~/.gemini/antigravity/brain/<conversation>/.system_generated/logs/transcript.jsonl`.
- **`.agents/` bundle:** not tested live yet. `npx skills add` is still pending in the roadmap.

## 4. Recording results

The version PR has one table with every scenario ID, per harness: pass, fail (with a link to the fix), N/A (with the reason) or not tested (with the reason). A failure blocks the release until it is fixed or explicitly accepted.

## 5. Status on 2026-12-13 (before v0.3.0-rc.3)

- **Claude Code**, development builds: O1, O2, O3, O4, O6 (dry-run PR only), N1, N2, S1, P1, T1, M1, N3, G1, G2 and G3 passed. Not yet: O5 (no review asked for changes), a real PR in O6, S2 and P2.
- **M1 failed once, on the 387202d build, and passed after the fix.** The coordinator ran `cd <bundle root> && node scripts/doctor.mjs …`, so the doctor read no `.bibman/models.json` and wrote its table inside the plugin folder. The doctor now refuses the bundle folder as the project. On the 6c8f751 build, with `--models implementer=opus` and `tiers.midTier: haiku` in the project: the implementer ran on Opus (invocation), the reviewer on Haiku (project), the explorer on the bundle's Sonnet, and `/telemetry --plugin-dir` showed `MATCH` for all three. The reviewer's cost shows `UNPRICED`, as expected: Haiku 5.5 is not in `pricing.json`.
- **G1–G3 on the da44af1 build (2026-12-13):**
  - **G1:** a `verifier` the preflight had not declared was denied, and launched after a second preflight that named it. A `reviewer` launched with `model: "haiku"` ran on its table model, Sonnet (`agent-<id>.meta.json`). The coordinator gets no message when the hook rewrites a model; `/telemetry` shows it.
  - **G2:** a free-text implementer brief was denied for its missing Owned Files list. The implementer's edit to `README.md`, outside its Owned Files, was denied at edit time, and it reported a `BLOCKER` without retrying.
  - **G3:** a `worker-lite` edit to the frozen law test was denied at edit time. The gate never reported `TAMPERED`, and the run ended `SEALED`.
  - **Fixed after G1:** the hook denied a brief whose `Owned Files:` list was not indented, which cost a relaunch. It now reads the list indented or not, and paths in backticks on the same line.
  - **Not covered:** none of the three runs launched an explorer, so the repo map has not run live yet. In G2, Claude Code's auto-mode permission check (not the guard) first refused the brief that asked the implementer to try the out-of-scope edit; the launch went ahead after manual approval.
- **Antigravity:** H1 passed (2026-12-14); the guard hook now ships in the Antigravity bundle. Live workflow scenarios are next.
