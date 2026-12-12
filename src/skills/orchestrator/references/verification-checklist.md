# Verification Checklist & Quality Rubric

Apply these phase gates and evidence standards before transitioning between orchestration phases or declaring completion.

---

## Phase-Gate Checklists

### Gate 1: Phase 1 → Phase 2 (Explore → Plan)
- [ ] All explorer slices returned structured briefs with `path:line` citations.
- [ ] Existing conventions, test runner commands, and build/typecheck commands are identified.
- [ ] Critical ambiguities in requirements or architecture have been resolved with the user.
- [ ] No source or config files have been modified.

### Gate 2: Phase 2 → Phase 3 (Plan → Execute — MANDATORY APPROVAL GATE)
- [ ] Acceptance criteria and explicit non-goals are documented.
- [ ] Interface Contracts are explicitly specified for every cross-unit boundary.
- [ ] Every Work Unit has an explicit `Owned Files` list, `Reference Files` list, and `Local Verification Command`.
- [ ] `Owned Files` across all Work Units within each wave are strictly disjoint.
- [ ] Shared hotspots (barrels, routers, schemas, manifests, lockfiles) are isolated into sequential/integration steps.
- [ ] Isolation mode (`shared` vs `isolation: "worktree"`) is explicitly chosen per wave.
- [ ] **User explicitly approved the plan**, or the invocation carries `--approved` or an `Approved plan:` line and the plan output says so. An imperative brief or an unattended session is not approval.

### Gate 3: Wave N → Wave N+1 Boundary
- [ ] All agents in Wave N returned `DONE` (no unresolved `BLOCKED` or `FAILED` units).
- [ ] Diff check confirms every agent edited only its `Owned Files`.
- [ ] Worktree branches (if used) are inspected, merged cleanly, and cleaned up.
- [ ] Planned shared-file integration edits for Wave N are complete.
- [ ] Wave-boundary smoke check (typecheck or targeted test) passed on the integrated workspace.

### Gate 4: Phase 4 → Complete (Verify & Review → Done)
- [ ] The deterministic checks (run by the coordinator, or by `verifier` when delegated) ran all acceptance checks **after the final edit** and returned `PASS` (or explicitly documented `NOT_TESTED` items with user acknowledgment).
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
