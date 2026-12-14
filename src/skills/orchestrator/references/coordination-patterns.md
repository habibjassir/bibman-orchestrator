# Coordination Patterns & Failure Recovery

Practical guidance for sizing tasks, isolating parallel edits, handling worktrees, running without custom agents, and recovering when waves go sideways.

---

## 1. Task Sizing Matrix

Choose the lightest coordination mode that preserves safety and clarity:

| Complexity Tier | Typical Signals | Recommended Strategy |
| :--- | :--- | :--- |
| **Tier 0: Direct** | 1–2 files, obvious root cause, <50 lines changed, single module | **Do not orchestrate.** Execute directly in the main session and verify. |
| **Tier 1: Standard Waves** | 3–8 files across 2–4 clean modules, clear boundaries, shared repo config | Run full 4-phase orchestration using **shared working tree** with strict disjoint `Owned Files` per wave. Prefer 1–3 Work Units in total; a single implementer plus reviewer is often enough. |
| **Tier 2: Worktree Waves** | 8+ files, cross-cutting refactors, parallel edits near shared tooling/build outputs, or risky architectural changes | Run full 4-phase orchestration with **`isolation: "worktree"`** per parallel `implementer` so each gets an isolated Git branch and working directory. |

---

## 2. Disjoint File Ownership Rules

Parallel subagents editing the same file cause silent overwrites and merge chaos. Prevent collisions structurally:

1. **One Owner Per File Per Wave:** Verify before presenting the Phase 2 plan that the intersection of `Owned Files` across all Work Units in the same wave is empty.
2. **Isolate Shared Hotspots:** Files frequently touched by multiple features must never be edited by parallel workers in the same wave:
   - Barrel exports (`index.ts`, `__init__.py`, `mod.rs`)
   - Central routers, dependency injection containers, or plugin registries
   - Database schemas, migrations, and generated lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`)
   - Top-level manifests (`package.json`, `pyproject.toml`, `tsconfig.json`)
   **Pattern:** Either put shared contract/manifest setup in **Wave 0 / Wave 1**, or defer all central wiring to a single **Integration Wave** (or direct orchestrator edit) after parallel leaf units complete.
3. **Read-Only Reference Sharing:** Multiple implementers may read the same files in `Reference Files` (types, interfaces, examples), provided none of them write to those files.

---

## 3. Worktree Isolation Playbook (Harnesses With Isolated Worktrees)

Use isolated worktrees when parallel implementers need isolated filesystems or run commands that mutate build/test caches, and the harness provides them (in Claude Code, `isolation: "worktree"` on the `Agent` call; see `references/harness-notes.md`). Without them, run such units in the shared tree, one per wave.

### When Launching a Worktree Unit
- Request an isolated worktree for each parallel `implementer` in the wave.
- Remind the agent in its brief to stay inside its worktree and commit or report its exact changed paths and branch/worktree reference.
- **Sync first when the run is not on the default branch.** A harness may create the worktree from the repository's default branch (for example `main`) rather than from the coordinator's branch (for example `develop` or a feature branch); Claude Code does. Start the brief with: write `.bibman/sync.json` as `{ "mergeBranch": "<run branch>", "utc": true }` and run `ship.mjs merge-worktree --spec .bibman/sync.json --json` inside the worktree, then stop with `BLOCKED` if it does not return `DONE`. In a measured run, skipping this cost a full wave: one implementer found no files to change, and the other changed an old version of its file.

### Wave-Boundary Merge Procedure
Before unlocking Wave N+1:
1. **Check Scope From the Reports:** each report lists its changed paths and its branch. A path outside its `Owned Files` goes to the reviewer or a fix brief; the coordinator does not open the diffs.
2. **Merge in Deterministic Order:** when the plan ships a branch, first create it with `ship.mjs branch`. Then run `ship.mjs merge-worktree` with `"removeWorktree": true` once per worktree branch, in Work Unit order (`WU-1`, then `WU-2`, ...). Each merge is a merge commit.
3. **Send Conflicts to an Integration Unit:** a conflict makes the script abort the merge and name the conflicted files. Brief one `implementer` to resolve them against the frozen Interface Contracts, then merge again.
4. **Run Integrated Check:** run the wave's one aggregate check on the merged tree before spawning Wave N+1.
5. **Clean Up:** `removeWorktree` removes each merged worktree and deletes its branch, never forced. A worktree with uncommitted changes is kept, and the script reports why. List kept worktrees in the final report. A discarded attempt (for example a retry after a wrong base) is never merged; name its worktree in the report so it can be removed.

---

## 4. Role Failure Protocol (No Fallback)

The orchestrator roles (`explorer`, `implementer`, `reviewer`, `verifier`) have no built-in fallback. A `general-purpose` agent inherits the coordinator's model and none of the role's tool limits, so a fallback silently runs the whole job on the most expensive model.

**Before planning (Phase 0):** run the doctor with the roles the run will use:

```bash
node <bundle root>/scripts/doctor.mjs --roles explorer,implementer,reviewer --json
```

`INVALID_BUNDLE` (a role missing, without a model, or with another harness's tool names) or `HARNESS_MISMATCH` stops the run before any planning is paid for.

**When a launch fails later** (rejected for having no usable tools, unknown agent type, launch error, or a launch that never produces a run):

1. Stop the run. Do not relaunch the work on another agent type or model.
2. Report it in this shape:

   ```markdown
   **Run stopped: role `<role>` could not launch.**
   - **Error:** <exact error text>
   - **Likely cause:** <bundle built for another harness | plugin installed or updated after this session started | agent file missing>
   - **Fix:** <install the matching bundle | start a new session | reinstall the plugin>, then run the doctor again.
   - **Completed so far:** <waves and units already done, from their reports>
   ```
3. Ask whether to run again after the fix. Running again is the user's decision.

---

## 5. Failure Modes & Recovery

| Failure Mode | Symptom | Action |
| :--- | :--- | :--- |
| **Missing File Ownership** | Implementer reports `BLOCKED` because an unowned file needs a change | Do **not** let it edit unowned files. Either wait for the current wave to finish and add a follow-up Work Unit, or pause and update the plan if the contract changed. |
| **Contract Drift** | Wave 1 produces a signature or type different from the frozen Interface Contract | Fix the producer unit to match the contract (preferred) or halt Wave 2, update the contract in the plan, and re-confirm with the user before continuing. |
| **Local Check Failure** | Implementer fails its unit tests or typecheck | Send up to **2** targeted fix briefs with the exact error output. On a second failure, stop and re-plan with the user. |
| **Role Launch Failure** | A launch is rejected, or never produces a run | Stop and report per section 4. Never substitute `general-purpose`. |
| **Scope Creep** | Reviewer spots edits to unrelated files | Send a fix brief to revert or split them out, then re-run the aggregate check before approving completion. |
| **Flaky / Environment-Blocked Tests** | Verification fails due to missing network, DB service, or non-deterministic timing | Re-run once to confirm flakiness vs real regression. Never mark `PASS` without a clean pass; report `NOT_TESTED` or `FAIL` with the exact environment gap. |
| **Remediation Loop Stall** | Phase 4 blockers persist after **1** remediation cycle (checks + delta review) | Stop autonomous retries and escalate to the user with exact diagnostics and options. |

---

## 6. Token Budget Levers

Where orchestration tokens actually go, and the lever that cuts each one without lowering the quality bar:

| Cost Driver | Why It Grows | Lever |
| :--- | :--- | :--- |
| **Coordinator context re-reads** | Every coordinator step re-reads the whole conversation; long reports and pasted logs are paid on every later step. | Reports of at most ~40 lines with details in `.bibman/reports/`, decisions from evidence instead of reading diffs, 3–5 line wave summaries, compaction between waves. |
| **Coordinator step count** | The session context starts at the harness's own prompt (often 75k+ tokens), so each extra coordinator step costs a full re-read. In a measured run with one implementer and one reviewer, the coordinator was about 72% of the estimated cost. In a two-increment build, about half its 191 steps were hands-on work (git, commands, reading). | Batch independent tool calls, launch a whole wave in one message, wait for notifications instead of polling. Delegate everything except zero-token scripts and one check per wave. |
| **Per-agent startup** | Each subagent loads its system prompt, tools, and brief, then reads files to orient itself. | Fewer, larger Work Units (max 3 implementers per wave); skip explorers when the request or earlier reports already name the files and line ranges. |
| **Subagent exploration** | Agents without precise context rediscover the codebase. | Briefs with exact paths, line ranges, and contracts; `BLOCKED` instead of sweeping. |
| **Deterministic checks as agents** | A verifier agent spends a full context to run commands whose result is an exit code. | The coordinator runs one filtered aggregate check per wave. |
| **Full re-reviews** | Re-auditing the entire increment after a small fix. | Delta review of the remediation diff plus prior findings; one remediation cycle, then escalate. |
| **Model tier** | Inheriting the flagship model in every role. | Mid tier for `implementer`/`reviewer`, per-launch high-tier escalation for security-sensitive or design-heavy units. |
