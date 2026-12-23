# Release Testing

Every release, release candidates included, is tested on every harness it ships for, not only Claude Code. A release is cut only after this pass. Its results, including what could not be tested and why, go in the version PR.

## 1. Automated checks (every PR, and again before the version PR)

| Check | Command | Expected |
|---|---|---|
| Full suite | `node --test build/build.test.mjs tests/*.test.mjs packaging/homebrew/render-formula.test.mjs packaging/release/pending-binaries.test.mjs engines/conformance/run-conformance.mjs engines/ts/gate.test.ts` | 0 failures |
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

## 5. Status at v0.3.0 (released 2026-12-14)

v0.3.0 shipped with these results. Scenarios marked "not tested" were accepted for that release, as the version PR records, and are the first ones to run for the next release.

| ID | Claude Code | Antigravity |
|---|---|---|
| O1 | pass | pass |
| O2 | pass | N/A (no session-to-session messages) |
| O3 | pass | pass |
| O4 | pass | pass |
| O5 | not tested (no review asked for changes) | not tested (no review asked for changes) |
| O6 | pass, dry-run PR only | pass, dry-run PR only |
| N1 | pass | pass |
| N2 | pass | pass |
| N3 | pass | pass |
| S1 | pass | pass |
| S2 | not tested | not tested |
| P1 | pass | pass |
| P2 | not tested | not tested |
| T1 | pass | pass, after the fix below |
| M1 | pass, after one fix | pass |
| G1 | pass | pass |
| G2 | pass | N/A (no caller role) |
| G3 | pass | N/A (no caller role) |
| H1 | probe done (ADR 005) | pass |

### After v0.3.0 (Claude Code, build 75c686b, 2026-12-22)

The scenarios v0.3.0 left untested ran on Claude Code and passed. Costs are estimates.

| ID | Result | What ran | Est. cost |
|---|---|---|---|
| O5 | pass | The first review returned `CHANGES_REQUESTED` (2 High), a fix brief went to an implementer, and the delta review returned `APPROVE`. Telemetry: `fix rounds=1`. | $1.04 |
| S2 | pass | `--mode deep` with 1 scout and 3 auditors: 9 findings confirmed, among them the three planted flaws (command injection, path traversal, predictable session tokens). The two guarded functions placed as decoys were not reported. No source file changed. | $1.54 |
| P2 | pass | `worker-lite` got `GATE_FAILED` twice, then `ALL_LAWS_HOLD`, and the audit ended `SEALED`. | $1.45 |
| Repo map | pass | The request did not say where the code was: the coordinator wrote the map, and the explorer read it first. The explorer went over its budget (47,044 new tokens against 40,000). | $0.91 |

Found in this round:

- **Fixed: the run guard ignored Claude Code's PowerShell tool.** On Windows, a preflight typed there did not start the guard, and `git` was not blocked. Confirmed live on the e7648d7 build (below).
- **Fixed: text in a heredoc could start a run.** Writing a file that contained a preflight command turned the guard on in a session that was not orchestrating.
- **Fixed: `/telemetry` counted a failed `gate.mjs verify` as passed** when the command hid its exit status (`…; echo $?`). It now reads the gate's verdict.
- **Fixed: `gate.mjs verify` printed only the exit code of a failed command.** The worker in P2 could not see which law failed. The three engines now print the failing lines. Covered by the conformance suite; no live run has reached a failed `verify` with it yet.

Follow-up runs on the e7648d7 build (2026-12-22):

- **Run guard with PowerShell: pass** ($0.78). Every coordinator command went through the PowerShell tool. The preflight started the guard, `git status` was denied during the run, and it ran after `--end-run`.
- **P2 with an incomplete work packet: `SEALED`, but without a retry** ($1.20). The packet left out two of the three rules. The worker read the frozen laws before editing and passed `verify` on the first attempt, so the gate's new failure lines were not used.
- **O6 with a real pull request: pass** ($0.94), in a private test repository. Two parallel implementers and a reviewer (`APPROVE`), then `ship.mjs` created the branch from `develop`, made one commit with the four planned files, pushed it and opened the pull request to `develop`. `main` and `develop` did not move, the commit used the configured identity and a UTC date, and the texts carried no attribution line.

Claude Code, guard scenarios repeated on the e7648d7 build (2026-12-23), because the guard changed after their first pass:

- **N2, G1 and G2: pass** ($0.77). The guard denied a coordinator edit, `git status`, a `general-purpose` launch, an undeclared `verifier`, an implementer brief without Owned Files, and an implementer edit outside them. A reviewer launched with `model: "haiku"` ran on its table model, Sonnet.
- **G3: pass** ($1.17). The guard denied `worker-lite` edits to the frozen law and to a file outside `ownedFiles`. The gate never reported `TAMPERED`. The worker ran `verify` before fixing anything, saw the three failing laws in the gate's output, passed on the second attempt, and the audit ended `SEALED`.

Antigravity, development build `87f580d` (2026-12-23):

- **O6 with a real pull request: pass.** Two parallel implementers and a reviewer (`APPROVE`), then `ship.mjs` made one commit with the four planned files, pushed it and opened the pull request to `develop` in the private test repository. The first `push` and `pr` were `REFUSED` by Antigravity's command sandbox, and the same steps passed outside it.
- **O5, N2 and G1: pass.** The guard denied `git status`, a coordinator edit and an undeclared `verifier`. The review returned `CHANGES_REQUESTED` (3 High), one fix brief followed, and the delta review returned `APPROVE`.
- **S2: pass.** Two scouts and two auditors confirmed 6 findings, among them the three planted flaws, and refuted 5 hypotheses. No source file changed.
- **P2: pass, with the retry.** The first `verify` failed and printed `not ok 3 - parts differ by at most one cent` and `not ok 4 - larger parts come first`. The worker's fix covered both, the second `verify` passed, and the audit ended `SEALED`.
- **Fixed: `/telemetry` missed signals on Antigravity.** It did not see verdicts sent with `send_message` before a closing sentence, and took a `REFUSED` step of `ship.mjs` as passed when `Pop-Location` followed it.

### Status at v0.3.1 (2026-12-23)

v0.3.1 ships with every scenario of the matrix passed on Claude Code and Antigravity, apart from those marked N/A in the table above. O5, a real pull request in O6, S2 and P2, not tested at v0.3.0, passed on both.

### Open for the next release

Every scenario has run on both harnesses. Optional: a first live run of the `.agents/` bundle.

### Details

- **Claude Code, M1:** it failed once, on the 387202d build, and passed after the fix. The coordinator ran `cd <bundle root> && node scripts/doctor.mjs …`, so the doctor read no `.bibman/models.json` and wrote its table inside the plugin folder. The doctor now refuses the bundle folder as the project. On the 6c8f751 build, with `--models implementer=opus` and `tiers.midTier: haiku` in the project: the implementer ran on Opus (invocation), the reviewer on Haiku (project), the explorer on the bundle's Sonnet, and `/telemetry --plugin-dir` showed `MATCH` for all three. The reviewer's cost shows `UNPRICED`, as expected: Haiku 5.5 is not in `pricing.json`.
- **Claude Code, G1–G3 on the da44af1 build (2026-12-13):**
  - **G1:** a `verifier` the preflight had not declared was denied, and launched after a second preflight that named it. A `reviewer` launched with `model: "haiku"` ran on its table model, Sonnet (`agent-<id>.meta.json`). The coordinator gets no message when the hook rewrites a model; `/telemetry` shows it.
  - **G2:** a free-text implementer brief was denied for its missing Owned Files list. The implementer's edit to `README.md`, outside its Owned Files, was denied at edit time, and it reported a `BLOCKER` without retrying.
  - **G3:** a `worker-lite` edit to the frozen law test was denied at edit time. The gate never reported `TAMPERED`, and the run ended `SEALED`.
  - **Fixed after G1:** the hook denied a brief whose `Owned Files:` list was not indented, which cost a relaunch. It now reads the list indented or not, and paths in backticks on the same line.
  - **Not covered:** none of the three runs launched an explorer, so the repo map has not run live yet. In G2, Claude Code's auto-mode permission check (not the guard) first refused the brief that asked the implementer to try the out-of-scope edit; the launch went ahead after manual approval.
- **Antigravity, on the `557e104` development build (2026-12-14):**
  - **O3, M1 and repo map:** doctor resolved all three layers (`implementer=pro` invocation, `reviewer=flash` project, `explorer=flash_lite` project), `repo-map.mjs` ran live (`7 of 7 files, 285 B`), `explorer` ran on `gemini-3.5-flash-lite` (`MATCH`, 6 steps, 26k new tokens), `implementer` and `reviewer` (`APPROVE`) finished cleanly (`5/5` tests), and `--end-run` closed the run.
  - **O4 and O6:** Wave 1 launched two parallel `implementer` units in the shared tree with disjoint `Owned Files` (no worktree steps), Wave 2 ran `reviewer` (`6/6` tests), and `ship.mjs` ran `branch`, `commit`, `push` (to a local bare remote) and `pr --dry-run`.
  - **N2 and G1:** the Antigravity guard hook denied a direct coordinator `edit_file`, denied an undeclared `research` launch and an undeclared `verifier` launch, and rewrote `Model` on an `implementer` launch (`Changed: Model`), which completed `4/4` tests.
  - **S1 and P1:** `/security-audit --mode facts` ran `preflight`, `bundle`, `security-auditor` (`FINDINGS_CONFIRMED`), `validate-verdicts`, wrote only under `.bibman/`, and ran `--end-run`. `/proofstack refactor` froze 8 laws (`lawgiver` + `init-laws`), passed `verify` on the first attempt (`worker-lite` on `flash`, `11/11` tests), and `formal-auditor` ran `check-receipt` and returned `SEALED`.
  - **Fixed after the Antigravity pass (T1 and BOM):**
    - `doctor.mjs` and `guard-state.mjs` now strip an optional UTF-8 BOM (`\uFEFF`) so JSON files written by Windows PowerShell 5.1 parse cleanly.
    - `/telemetry` on Antigravity transcripts now detects invoked skills (`USER_INPUT` slash commands and `SKILL.md` reads) so scope checks run, reads `args.Path` (`.bibman/` writes count as `engine`), pairs `PLANNER_RESPONSE` tool calls 1-to-1 with `GENERIC` results so hook-denied launches report `blocked-by-hook` without shifting subsequent subagent transcripts, parses `Command exited with code N.` (including PowerShell `Set-Location` prefixes and `ship.mjs branch`), and captures `send_message` verdicts (`APPROVE`, `SEALED`).
  - **Observed Antigravity runtime note:** tier aliases `flash` and `pro` map to internal model IDs (such as `gemini-4-hydrogen-tiered-high` / `xhigh`) that do not contain `"flash"` or `"pro"` in the ID string, so `/telemetry` reports `OVERRIDE_OR_DRIFT` rather than guessing codenames; `flash_lite` (`gemini-3.5-flash-lite`) reports `MATCH`. Also, when an agent file declares `model: inherit`, Antigravity kept the parent's model even when `Model` was passed or overwritten on `invoke_subagent`.

## After the release

The checksum of the tag tarball exists only once the tag is pushed, so the Homebrew formula follows the release: render it for the new tag ([steps](signing-and-verification.md#3-installing-proofstack-gate-from-source-zero-os-friction)) and open a PR to `develop`.
