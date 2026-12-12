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

## 3. Worktree Isolation Playbook (`isolation: "worktree"`)

Use `isolation: "worktree"` on the `Agent` tool when parallel implementers need isolated filesystems or run commands that mutate build/test caches.

### When Calling the Agent Tool
- Pass `isolation: "worktree"` for each parallel `implementer` in the wave.
- Remind the agent in its brief to stay inside its worktree and commit or report its exact changed paths and branch/worktree reference.

### Wave-Boundary Merge Procedure
Before unlocking Wave N+1:
1. **Inspect Each Worktree Diff:** Run `git status` and `git diff` in each worktree (or compare its branch against `HEAD`). Confirm no out-of-scope files were modified.
2. **Merge in Deterministic Order:** Merge worktree branches into the integration branch in Work Unit order (`WU-1`, then `WU-2`, ...).
3. **Resolve Conflicts Centrally:** If two worktrees touched an unexpected shared line, resolve the conflict cleanly in the integration branch against the frozen Interface Contracts rather than picking one blindly.
4. **Run Integrated Smoke Check:** Run typecheck/build/targeted tests on the merged tree before spawning Wave N+1.
5. **Clean Up:** Remove merged temporary worktrees and branches so stale worktrees do not accumulate.

---

## 4. Graceful Fallback Without Custom Agents

If a plugin agent is rejected at launch for having no usable tools, the installed bundle was probably built for another harness. Run the bundle's zero-token doctor (`node scripts/doctor.mjs` from the installed plugin folder): `HARNESS_MISMATCH` means the right bundle must be installed. Until then, use the fallbacks below.

If `agents/` (or `.claude/agents/`) (`explorer`, `implementer`, `reviewer`, `verifier`) is not present in a project, orchestrate using the harness's built-in subagent types:

| Orchestrator Role | Built-in `Agent` Type | Required Prompt Guardrails |
| :--- | :--- | :--- |
| `explorer` | `Explore` | Explicitly enforce read-only investigation and request the Explorer return schema with `path:line` citations. |
| `implementer` | `general-purpose` | Paste the full Implementer Brief, highlighting strict `Owned Files` and exact Interface Contracts. |
| `reviewer` | `general-purpose` | Start the prompt with: `"STRICTLY READ-ONLY CODE REVIEW: Do NOT use Write, Edit, or NotebookEdit. Only use Bash for read-only git inspection (git status, git diff, git log)."` |
| `verifier` (optional; coordinator runs checks by default) | `general-purpose` | Start the prompt with: `"STRICTLY READ-ONLY VERIFICATION: Do NOT modify any source, config, or test files. Only read files and run the listed verification commands via Bash."` |

---

## 5. Failure Modes & Recovery

| Failure Mode | Symptom | Action |
| :--- | :--- | :--- |
| **Missing File Ownership** | Implementer reports `BLOCKED` because an unowned file needs a change | Do **not** let it edit unowned files. Either wait for the current wave to finish and add a follow-up Work Unit, or pause and update the plan if the contract changed. |
| **Contract Drift** | Wave 1 produces a signature or type different from the frozen Interface Contract | Fix the producer unit to match the contract (preferred) or halt Wave 2, update the contract in the plan, and re-confirm with the user before continuing. |
| **Local Check Failure** | Implementer fails its unit tests or typecheck | Allow up to **2** targeted retries with exact error output. On a second failure, stop and inspect or re-plan. |
| **Scope Creep** | Reviewer or diff check spots edits to unrelated files | Revert unauthorized edits or split them out, then re-run the deterministic checks before approving completion. |
| **Flaky / Environment-Blocked Tests** | Verification fails due to missing network, DB service, or non-deterministic timing | Re-run once to confirm flakiness vs real regression. Never mark `PASS` without a clean pass; report `NOT_TESTED` or `FAIL` with the exact environment gap. |
| **Remediation Loop Stall** | Phase 4 blockers persist after **1** remediation cycle (checks + delta review) | Stop autonomous retries and escalate to the user with exact diagnostics and options. |

---

## 6. Token Budget Levers

Where orchestration tokens actually go, and the lever that cuts each one without lowering the quality bar:

| Cost Driver | Why It Grows | Lever |
| :--- | :--- | :--- |
| **Coordinator context re-reads** | Every coordinator step re-reads the whole conversation; long reports and pasted logs are paid on every later step. | Short structured reports, `git diff --stat` plus targeted hunks, 3–5 line wave summaries, compaction between waves. |
| **Coordinator step count** | The session context starts at the harness's own prompt (often 75k+ tokens), so each extra coordinator step costs a full re-read. In a measured run with one implementer and one reviewer, the coordinator was about 72% of the estimated cost. | Batch independent tool calls, launch a whole wave in one message, wait for notifications instead of polling, ranged reads. |
| **Per-agent startup** | Each subagent loads its system prompt, tools, and brief, then reads files to orient itself. | Fewer, larger Work Units (max 3 implementers per wave); skip explorers when a few targeted reads suffice. |
| **Subagent exploration** | Agents without precise context rediscover the codebase. | Briefs with exact paths, line ranges, and contracts; `BLOCKED` instead of sweeping. |
| **Deterministic checks as agents** | A verifier agent spends a full context to run commands whose result is an exit code. | Coordinator runs checks directly with filtered output. |
| **Full re-reviews** | Re-auditing the entire increment after a small fix. | Delta review of the remediation diff plus prior findings; one remediation cycle, then escalate. |
| **Model tier** | Inheriting the flagship model in every role. | Mid tier for `implementer`/`reviewer`, per-launch high-tier escalation for security-sensitive or design-heavy units. |
