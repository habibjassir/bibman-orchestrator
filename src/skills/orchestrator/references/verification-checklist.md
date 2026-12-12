# Verification Checklist & Quality Rubric

Apply these phase gates and evidence standards before transitioning between orchestration phases or declaring completion.

---

## Phase-Gate Checklists

### Gate 0: Phase 0 → Phase 1 (Preflight → Explore)
- [ ] `doctor.mjs --roles <every role this run uses>` returned `OK` or `OK_HARNESS_NOT_DETECTED`, or the script is not available and the output says so.
- [ ] On `INVALID_BUNDLE` or `HARNESS_MISMATCH`, the run stopped with the doctor's errors and the fix. It did not continue on built-in agent types.

### Gate 1: Phase 1 → Phase 2 (Explore → Plan)
- [ ] All explorer slices returned structured briefs with `path:line` citations.
- [ ] Existing conventions, test runner commands, and build/typecheck commands are identified.
- [ ] Critical ambiguities in requirements or architecture have been resolved with the user.
- [ ] No source or config files have been modified.

### Gate 2: Phase 2 → Phase 3 (Plan → Execute — MANDATORY APPROVAL GATE)
- [ ] Acceptance criteria and explicit non-goals are documented.
- [ ] Every acceptance criterion has an Acceptance Command with an expected result.
- [ ] Every role the plan uses passed the doctor (run it again for any role added since Phase 0).
- [ ] Interface Contracts are explicitly specified for every cross-unit boundary.
- [ ] Every Work Unit has an explicit `Owned Files` list, `Reference Files` list, and `Local Verification Command`.
- [ ] `Owned Files` across all Work Units within each wave are strictly disjoint.
- [ ] Shared hotspots (barrels, routers, schemas, manifests, lockfiles) are isolated into sequential/integration steps.
- [ ] Isolation mode (`shared` vs `isolation: "worktree"`) is explicitly chosen per wave.
- [ ] **User explicitly approved the plan**, or the invocation carries `--approved` or an `Approved plan:` line and the plan output says so. An imperative brief or an unattended session is not approval.

### Gate 3: Wave N → Wave N+1 Boundary
- [ ] All agents in Wave N returned `DONE` (no unresolved `BLOCKED` or `FAILED` units).
- [ ] Every report lists only its `Owned Files` and states that the contracts are met.
- [ ] Worktree branches (if any) were merged with `ship.mjs merge-worktree`; conflicts, cleanup and planned shared-file wiring went to an integration unit.
- [ ] The coordinator's one aggregate check for the wave passed on the integrated workspace.
- [ ] The coordinator made no edits and ran no commands other than zero-token scripts and that check.

### Gate 4: Phase 4 → Complete (Verify & Review → Done)
- [ ] The Acceptance Commands (run by the coordinator as its aggregate check, or by `verifier` when delegated) ran **after the final edit** and matched their expected results, or `NOT_TESTED` items are documented with user acknowledgment.
- [ ] Any fix was made by a subagent from a fix brief, never by the coordinator.
- [ ] Commits, pushes and PRs (only if asked for) went through `ship.mjs` and its result is quoted; no refusal was worked around.
- [ ] The run ended with `doctor.mjs --end-run` after the final report.
- [ ] `reviewer` inspected the full integrated diff and returned `APPROVE` with zero unresolved `Critical` or `High` findings.
- [ ] No unauthorized edits, skipped/weakened tests, leaked secrets, or local machine paths exist in the diff.

---

## Code Review Severity Rubric

Use these definitions uniformly in `reviewer` evaluations and remediation triage:

| Severity | Definition | Gate Policy |
| :--- | :--- | :--- |
| **Critical** | Security vulnerability, data loss/corruption, broken core invariant, auth/permission bypass, or runtime crash in primary flow. | **Blocks completion.** Must fix and re-verify. |
| **High** | Violated Interface Contract, unmet acceptance criterion, missing critical edge-case handling, broken concurrency/state guard, or disabled/weakened tests. | **Blocks completion.** Must fix and re-verify. |
| **Medium** | Suboptimal error message, missing secondary edge-case test, minor maintainability duplication, or non-blocking scope/style mismatch. | Fix only if quick, safe, and in-scope; otherwise report as follow-up. |
| **Low** | Minor naming nit, optional polish, or non-urgent doc refinement. | Report as optional follow-up; do not trigger extra churn waves. |

---

## Evidence Integrity Rules

1. **Fresh Execution Only:** Test, lint, typecheck, and build results are valid **only** if executed after the last file modification. Any subsequent edit invalidates prior passes.
2. **Exact Reporting:** Always report the exact command run, exit code, and observed pass/fail/skip counts. Never paraphrase a partial or filtered run as a full suite pass.
3. **No Test Weakening:** Deleting tests, adding `.skip`, loosening assertions, or mocking out the system under test to force green output is treated as a **High** severity blocker.
4. **Honest Gaps:** If a required check could not run (missing credentials, external service unavailable, GUI-only flow), report it explicitly as `NOT_TESTED` with the exact blocker—never infer or fabricate a pass.
