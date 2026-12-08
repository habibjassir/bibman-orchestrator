# Playbook: Bugfix (Regression-Law First)

Use when diagnosing and fixing a defect so the bug can never recur silently.

---

## Goal
Prove the bug exists with a failing regression law **before** delegating the fix, then prove the fix deterministically without expanding blast radius.

## Steps

### 1. Reproduce & Freeze Regression Law (`High-Tier` / `lawgiver`)
1. Reproduce the defect and identify the exact root cause and violated invariant.
2. Write a minimal, deterministic regression test (in a dedicated `lawFile`, e.g. `tests/regression-<id>.*`) asserting the correct invariant.
3. **Pre-Freeze Red Check:** Run the regression test against the current codebase and confirm it **FAILS** for the exact reported bug (never freeze a law that already passes).
4. Freeze the regression `lawFile` (plus any related invariant test files) via `gate.mjs init-laws`.
5. Scope `ownedFiles` strictly to the minimal source file(s) required for the root-cause fix, and set a tight `maxDiffLines` budget when appropriate.
6. Draft the **Low-Inference Work Packet** stating the root cause, the exact invariant that failed, and what must change.

### 2. Bounded Fix (`Low-Tier` / `worker-lite`)
1. Apply the minimal root-cause fix inside `ownedFiles` (no workarounds, no suppressing errors, no editing tests).
2. Run `gate.mjs verify --laws .proofstack/<taskId>.laws.json` (max 3 cycles).
3. Confirm both the new regression law and existing suite pass (`ALL_LAWS_HOLD`).

### 3. Root-Cause Audit (`High-Tier` / `formal-auditor`)
1. Run `gate.mjs check-receipt` to confirm `VALID`.
2. Verify the fix addresses the **root cause** rather than masking a symptom for one input.
3. Check sibling code paths for the same mistake (flag as follow-up if outside `ownedFiles`).
4. Emit `SEALED` or `REJECTED`.
