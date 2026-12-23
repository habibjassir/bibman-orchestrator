# Delegation Templates & Schemas

Use these templates verbatim when spawning subagents, presenting the approval gate plan, and reporting final results. Because subagents start with a fresh context window, every brief must be self-contained.

---

## 1. Explorer Brief (`explorer`)

### Prompt Template

```markdown
You are investigating one focused slice of the repository in strictly READ-ONLY mode.

## Task Context
<1–3 sentences describing the overall goal>

## Your Slice
- Focus areas / directories / symbols: <explicit scope>
- Out of scope (handled by other explorers): <what to skip>

## Start Here
<Only when the slice is not located; otherwise leave this section out.>
Read `.bibman/repo-map.md` first: it lists the files of the repository with their exported symbols. Pick what to read from it instead of listing folders or searching for symbols it already names.

## Questions to Answer
1. <Specific architectural or symbol question>
2. <Specific convention, caller, or test-pattern question>
3. <Specific risk or edge-case question>

## Required Return Format
At most ~40 lines, evidence-backed, no pasted files. Put anything longer in `.bibman/reports/<slice-id>.md` and name that file here:
- **Entry Points & Key Symbols:** `path/to/file:line` — role
- **Existing Conventions & Patterns:** bullets with `path/to/file:line`
- **Relevant Tests & Commands:** test files and exact runner commands found in config
- **Dependencies & Hotspots:** shared files, tight couplings, or invariants
- **Open Unknowns / Risks:** anything unclear or potentially conflicting
```

---

## 2. Approval Gate Plan (Phase 2 Output)

Present this structure to the user and **wait for explicit approval** before editing files or spawning `implementer` agents. Only an invocation that contains `--approved` or a line starting with `Approved plan:` proceeds without waiting; then end the plan with the pre-approval line below instead of the approval question.

```markdown
## Orchestration Plan

### Goal & Acceptance Criteria
- **Goal:** <concise outcome>
- **Acceptance Criteria:**
  1. <observable criterion 1>
  2. <observable criterion 2>
- **Acceptance Commands** (how the coordinator will decide, without reading code):
  | Criterion | Command | Expected Result |
  | :--- | :--- | :--- |
  | 1 | `<cmd>` | `exit 0` / `<N> passed` / `<output line>` |
- **Non-Goals / Out of Scope:** <explicit exclusions>

### Synthesized Context Brief
- <Key architectural findings with `path:line` citations>
- <Conventions and constraints to preserve>
- **Baseline Checks Discovered:** `<typecheck / test / lint commands>`

### Interface Contracts (Frozen Before Wave 1)
<Exact type signatures, function names, routes, file exports, or data schemas shared across Work Units>

### Execution Waves & File Ownership

#### Wave 1 (Parallel)
| Work Unit | Agent | Owned Files (Writable) | Isolation | Depends On | Local Check |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `WU-1` | `implementer` | `path/a.ts`, `path/a.test.ts` | `shared` / `worktree` | `—` | `<cmd>` |
| `WU-2` | `implementer` | `path/b.ts`, `path/b.test.ts` | `shared` / `worktree` | `—` | `<cmd>` |

#### Wave 2 (Depends on Wave 1)
| Work Unit | Agent | Owned Files (Writable) | Isolation | Depends On | Local Check |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `WU-3` | `implementer` | `path/index.ts`, `path/integration.test.ts` | `shared` | `WU-1`, `WU-2` | `<cmd>` |

### Role Models (from the doctor)
| Role | Model | Effort | Source | Launch Model |
| :--- | :--- | :--- | :--- | :--- |
| `implementer` | `<model>` | `<effort or session>` | `bundle` / `project` / `invocation` | `<model to pass, or —>` |
- **Warnings:** <every `WARNING` line from the doctor, or `none`>
- To change a role's model, answer with `role=model` (for example `implementer=opus`); the doctor runs again with `--models` before Wave 1.

### Final Verification & Review Plan
- **Preflight:** `doctor.mjs --roles <roles>` -> `<status>` (or `not available`)
- **Aggregate check (run by the coordinator, one per wave):** `<single aggregate command running the Acceptance Commands>`
- **Integration unit (if any):** `<WU-ID>` for worktree merges and shared-file wiring
- **Reviewer focus & tier:** <contract adherence, security/edge cases, scope discipline> — `mid` | `high` (high when security-sensitive)

### Risks & Open Questions
- <Any assumption, hotspot, or trade-off requiring confirmation>

---
**Approval Gate:** Reply with approval (or requested adjustments) to begin Wave 1. No files have been modified.
<!-- Pre-approved runs only, replacing the line above: -->
**Approval Gate:** Proceeding under explicit pre-approval (`--approved` | `Approved plan:`). No files had been modified before this plan.
```

---

## 3. Implementer Brief (`implementer`)

### Prompt Template

```markdown
You are executing Work Unit `<WU-ID>` as part of an approved multi-agent plan.

## Objective
<Exact, bounded implementation goal for this unit>

## File Ownership Boundary (STRICT)
- **Owned Files (you MAY create or edit ONLY these):**
  - `<path/to/owned-file-1>`
  - `<path/to/owned-test-file>`
- **Reference Files (READ-ONLY — do NOT modify):**
  - `<path/to/reference-file>:<start>-<end>` — <why it matters>

Read only these paths and ranges plus what the Interface Contracts point to. Do not sweep the repository; if essential context is missing, report `BLOCKED`.

If completing this unit requires modifying any file outside `Owned Files`, STOP immediately without editing unowned files and report it as a `BLOCKER`.

## Interface Contracts (Must Match Verbatim)
<Paste exact types, signatures, schemas, or export names this unit consumes or exposes>

## Constraints & Conventions
- Follow existing repo style and patterns seen in `<reference file>`.
- Write or update unit tests covering happy paths and edge cases for this unit.
- Never delete, skip, or weaken existing tests to make checks pass.
- Do not install new dependencies or refactor unrelated code.

## Local Verification Command
Run before reporting completion:
- `<exact command(s)>`

## Required Return Format
Return only this structured report (at most ~20 lines; no code, no full logs). Put longer logs in `.bibman/reports/<WU-ID>.md` and name the file. Never commit `.bibman/`:
- **Work Unit:** `<WU-ID>`
- **Status:** `DONE` | `BLOCKED` | `FAILED`
- **Files Modified / Created:** `<exact list>`
- **Contract Compliance:** `MATCHES` or exact mismatch details
- **Checks Executed:** `<command>` -> `<exit code>` (`<pass/fail summary>`)
- **Deviations / Blockers / Notes:** `<concise notes or "None">`
- **Details File:** `.bibman/reports/<WU-ID>.md` or `None`

If the brief is ambiguous (a file, contract, or expected result is unclear), stop and report `BLOCKED` with the question instead of guessing.
```

---

## 4. Reviewer Brief (`reviewer`)

### Prompt Template

```markdown
You are performing an independent READ-ONLY code review of the integrated changes. Do not edit any files.

## Approved Plan & Contracts
- **Goal:** <summary>
- **Acceptance Criteria:** <list>
- **Interface Contracts:** <summary or signatures>
- **Authorized Files Changed:** <expected file list across waves>

## Review Instructions
1. Inspect the actual workspace diff (`git status`, `git diff`, and untracked files) plus relevant surrounding context.
2. Audit strictly against:
   - Contract compliance and cross-module integration
   - Correctness, edge cases, error handling, and concurrency/state invariants
   - Security, input validation, and privacy/secret hygiene
   - Scope discipline (flag unauthorized file edits or unrelated refactoring)
   - Test quality (verify assertions actually test behavior rather than trivial mocks or skipped tests)

## Required Return Format
- **Verdict:** `APPROVE` | `CHANGES_REQUESTED`
- **Scope Check:** `CLEAN` or list of unexpected/out-of-scope edits
- **Findings (Ranked by Severity):**
  - `[Critical|High|Medium|Low]` `path/to/file:line` — <issue>, <impact>, <suggested fix>
- **Summary:** <2–4 concise sentences>
```

### Delta Re-Review Template (after remediation)

```markdown
MODE: DELTA. STRICTLY READ-ONLY. Do not edit any files.

## Scope
- **Remediation diff:** `git diff <pre-remediation-sha>..HEAD` (or files: <list>)
- **Prior findings to confirm resolved:**
  - `[High]` `path:line` — <finding>

## Instructions
Confirm each prior finding is resolved and the remediation introduced no regression or scope creep. Do not re-audit code outside the remediation diff.

## Required Return Format
- **Verdict:** `APPROVE` | `CHANGES_REQUESTED`
- **Prior Findings:** `<finding>` -> `RESOLVED` | `OPEN` (`path:line`, reason)
- **New Findings (only in the delta):** `[Severity]` `path:line` — <issue>, <fix>
```

---

## 5. Verifier Brief (`verifier`)

Optional: by default the coordinator runs one filtered aggregate check per wave itself. Use this brief only when checks need multi-step environment setup or produce output too large to filter.

### Prompt Template

```markdown
You are performing independent verification in READ-ONLY mode. Do not modify any source, config, or test files.

## Acceptance Criteria to Verify
1. <Criterion 1>
2. <Criterion 2>

## Commands to Execute (In Order)
1. `<typecheck command>`
2. `<lint command>`
3. `<test command>`
4. `<build command>`

## Rules
- Run every command against the current integrated workspace.
- Do not skip, relax, or edit tests.
- Report exact exit codes, counts, and concise failure excerpts. If a check cannot run in this environment, report `NOT_TESTED` with the exact reason.

## Required Return Format
- **Verdict:** `PASS` | `FAIL`
- **Command Results:**
  | Command | Exit Code | Result | Summary / Notes |
  | :--- | :--- | :--- | :--- |
  | `<cmd>` | `0` | `PASS` | `<e.g. 42 passed, 0 failed>` |
- **Acceptance Criteria Matrix:**
  - Criterion 1: `PASS` | `FAIL` | `NOT_TESTED` — `<evidence>`
- **Failure Diagnostics:** `<exact failing test names or compiler errors, or "None">`
```

---

## 6. Final Orchestration Report (Phase 4 Output)

```markdown
## Final Orchestration Report

### Outcome
<1–3 sentences summarizing what was delivered and overall status>

### Changes by Wave
- **Wave 1:** `<WU-1>` (`path/a.ts`), `<WU-2>` (`path/b.ts`)
- **Wave 2:** `<WU-3>` (`path/index.ts`)

### Independent Verification (Acceptance Commands)
| Criterion | Command | Expected | Observed | Outcome |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `<cmd>` | `exit 0` | `exit 0` | `PASS` |
| 2 | `<cmd>` | `<N> passed` | `<N> passed` | `PASS` |

### Independent Review (`reviewer`)
- **Verdict:** `APPROVE`
- **Resolved Blockers:** <summary or "None">
- **Non-Blocking Follow-ups:** <Medium/Low items or "None">

### Model & Token Telemetry (only when requested: `node skills/telemetry/scripts/telemetry.mjs report`)
- **High-Tier Coordinator:** `declared=<model>` | `observed=<model | UNVERIFIED_BY_HARNESS>`
- **Subagents Executed:** `<role>: declared=<model> | observed=<model | UNVERIFIED_BY_HARNESS>`
- **Token Usage:** `<new tokens and estimated cost per run, quoted from /telemetry>` — or, without a `/telemetry` run, `<figures returned by the harness>` labeled "harness-reported, partial". Never present partial counts as totals.

### Untested / Residual Risks
- <Any manual step, environment constraint, or follow-up item, or "None">
```

---

## 7. Ship Spec (`.bibman/ship.json`, for `ship.mjs`)

Write only the keys the step needs. Unknown keys are a spec error.

```json
{
  "branch": "feature/012-short-name",
  "message": "feat(scope): what changed and why, in the repository's language",
  "files": ["src/a.ts", "src/a.test.ts"],
  "base": "develop",
  "title": "Pull request title",
  "body": "What changes, why, and how it was tested (commands and results from the reports).",
  "utc": true,
  "protectedBranches": ["develop"]
}
```

| Key | Used by | Meaning |
| :--- | :--- | :--- |
| `branch` | `branch`, `commit`, `push` | Feature branch of the run. `branch` creates it from the current branch (or switches to it) before worktree merges; `commit` creates it the same way. Protected branches are refused. |
| `message` | `commit` | Commit message. |
| `files` | `commit` | Exactly the files to commit, from the reports. A folder covers the files under it. `.bibman/` is refused. |
| `remote` | `push` | Remote name, `origin` by default. |
| `base`, `title`, `body`, `draft` | `pr` | Pull request target branch, title, body, and draft flag. |
| `utc` | `commit`, `merge-worktree` | Write commit dates in UTC. |
| `protectedBranches` | all | Branches never committed to or pushed, added to `main` and `master`. |
| `mergeBranch` | `merge-worktree` | Worktree branch to merge into the current branch with a merge commit. |
| `removeWorktree` | `merge-worktree` | After a successful merge, remove the worktree that holds `mergeBranch` and delete the branch (never forced; a dirty worktree is kept and reported). `main`, `master`, `develop`, protected branches and a branch no worktree holds are never deleted. |

