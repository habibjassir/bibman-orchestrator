---
name: security-audit
description: Read-only adversarial security and privacy audit workflow. Uncovers design gaps, protocol/state-machine bypasses, code vulnerabilities, injections, authz/permission flaws, secret/workstation-path leaks, and CI/GitHub Actions workflow risks using a 0-token static pre-scanner, parallel scouts, and a strict 4-proof adversarial disproof gate (zero false positives without file:line evidence), with an optional approval-gated bridge to /proofstack bugfix playbooks.
argument-hint: "[full-repo | --diff <git-ref> | --mode facts|deep | target slice/module]"
disable-model-invocation: false
---

# Security Audit — Zero-Token Pre-Scan & Adversarial Disproof

Audit repositories or diffs in **strictly READ-ONLY defensive mode** across architecture, protocol invariants, source code, secrets/privacy, and CI/CD workflows — filtering every candidate through an adversarial disproof pass so **zero unverified findings or `file:line`-free claims** ever enter the final report.

---

## Execution Modes (`--mode facts` Default vs `--mode deep`)

- **`--mode facts` (Default — Low-Token Closed-Bundle Pipeline, agnostic across all harnesses):**
  1. **Single-Step Preflight (`0` LLM tokens):** Run `node skills/security-audit/scripts/audit-scan.mjs preflight --json` (add `--diff <git-ref>` for PRs, or `--cache-dir <dir>` outside git to reuse per-file facts). Returns `fsOps`, `parityMatrix`, `dictLookups`, `commandExecs`, `inputEntries`, `scanSummary`, and capped compact `nonFixturePointers` in **1 step**.
  2. **Hypothesis & Bundle (`0` LLM tokens):** Derive candidate hypotheses from the compact tables + documented invariants (no coordinator source-reading tool loops), then package exact line ranges via `node skills/security-audit/scripts/audit-scan.mjs bundle --request <req.json> --context 25 --json` (pass `--cache-dir <dir>` to reuse cached verdicts matching `bundleSha256`).
  3. **Closed-Bundle Judge (`<= 2` rounds):** Have `security-auditor` (or the single-thread turn when subagents are unavailable) adjudicate **only** from the packaged bundle without open `Grep`/`Read`/`Bash` search loops, returning compact verdict JSON (`validate-verdicts` schema). Request at most 1 follow-up bundle round (`needRanges`) if a caller/guard range is missing, then verify every citation mechanically with `node skills/security-audit/scripts/audit-scan.mjs validate-verdicts --verdicts <file.json> --bundle <bundle.json> --json`.
- **`--mode deep` (Opt-In Exploratory Scout + Auditor Waves):**
  Runs open `security-scout` slices and `security-auditor` range-search waves (Phases D1–D3 below) to hunt novel vulnerability classes not yet covered by deterministic extractors; graduate newly discovered classes into `skills/security-audit/scripts/facts.mjs`.

---

## Core Principles

1. **100% Read-Only & Defensive by Default:** Never modify repository files, never write `.proofstack/` artifacts during the audit, and never craft live offensive payloads or probe external targets. Verification is strictly static: source-to-sink dataflow, call-graph inspection, protocol state transitions, and configuration invariants.
2. **Zero-Token Preflight & Extractors First:** Always start with `skills/security-audit/scripts/audit-scan.mjs preflight --json` (`0` LLM tokens, masked excerpts) to obtain compact fact tables (`fsOps`, `parityMatrix`, `dictLookups`, `commandExecs`, `inputEntries`), slice counts, and capped non-fixture pointers in a single step.
3. **Closed-Bundle Reasoning by Default (`--mode facts`):** Avoid open-ended agent search loops (`steps × context`) by default: package cited ranges with `bundle`, adjudicate inside closed context (`<= 2` rounds), verify citations mechanically with `validate-verdicts`, and reserve open `security-scout` exploration for opt-in `--mode deep` runs.
4. **Adversarial Disproof Gate (4-Proof Rule):** Every candidate pointer or scout hypothesis is treated as **false until proven**. `security-auditor` attempts to refute each candidate by checking callers, types, allowlists, and guards. Survivors require all 4 proofs; refuted items are dropped (recording only their count), and external infrastructure assumptions are isolated into `External Trust Assumptions`.
5. **Approval-Gated Bridge to `/proofstack` (`bugfix`):** Every confirmed finding ships with a structured **Proofstack Bugfix Blueprint**, but remediation starts **only** after explicit operator approval at the end of the report.
6. **Lean Coordinator (Context Is Paid on Every Step):** Every coordinator step re-sends its whole context, so cost grows with *steps × context size*. The coordinator orchestrates and decides; subagents read code. See [Coordinator Context Discipline](#coordinator-context-discipline-token-budget).
7. **Preflight and No Silent Fallback:** Before the `audit-scan.mjs` preflight, run the bundle doctor with the roles this run uses: `node <bundle root>/scripts/doctor.mjs --roles security-auditor --json` in `--mode facts`, and `--roles security-scout,security-auditor` in `--mode deep`. The bundle root is the plugin folder that holds `skills/`; in an `.agents/` install, use `.agents/scripts/doctor.mjs`. Run it from the project root, without `cd` into the bundle: the doctor reads the project's `.bibman/models.json` from the folder it runs in.
   - On `INVALID_BUNDLE`, `HARNESS_MISMATCH` or `CONFIG_ERROR`, stop with the doctor's errors and the fix.
   - The doctor prints each role's model and the layer it came from: `--models role=model` when the request names one, then the project's `.bibman/models.json`, then the bundle. When a row says `launch it with model "<m>"`, pass that model on every launch of that role. Report every `WARNING` line. Never choose models on your own.
   - If the script does not exist, state `Doctor preflight: not available` and continue.
   - If a role fails to launch later, stop and report the role, the exact error, the likely cause and the fix, then ask whether to run again.
   - Never relaunch the work on `general-purpose` or another agent type or model.
   - Read `references/harness-notes.md` once, before the preflight: it says how this bundle's harness launches the roles. Where the bundle installs a guard hook (Claude Code), the preflight also starts the run guard hook. It blocks roles the preflight did not declare, coordinator edits outside `.bibman/`, and `git` or `gh` typed by the coordinator. End the run after the report with `node <bundle root>/scripts/doctor.mjs --end-run`.

---

## Coordinator Context Discipline (Token Budget)

These rules bind the coordinator (the top-level workflow running this skill). They do not weaken the 4-proof rule: verification happens inside isolated auditor windows, not in the coordinator's.

1. **Never read source code in the coordinator.** Never open or read source files under the audited slices, and run no full `git diff`. The coordinator reads only this skill's files, the `preflight` (or `scan --summary` / capped compact pointer) JSON output, `bundle` / `validate-verdicts` JSON, and the project's top-level security docs, each at most ~200 lines. Anything deeper goes into a closed `bundle` (or a `--mode deep` brief as `path:line` ranges).
2. **Never re-verify a subagent's result in the coordinator.** If a verdict looks wrong, launch one new closed-bundle auditor for that hypothesis with the doubt stated; do not open the files yourself.
3. **Write nothing but script inputs.** The coordinator runs only the zero-token scripts (`doctor.mjs`, `audit-scan.mjs`, `facts.mjs`, `telemetry.mjs`). The only files it writes are their JSON inputs (`bundle` requests, verdict files), and those go under `.bibman/`, which is never committed. Notes and the report stay in the reply.
4. **Keep subagent returns compact.** Default `--mode facts` judges return only compact verdict JSON matching `validate-verdicts` (about 300–600 tokens per group). In `--mode deep`, briefs demand the structured formats in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md), with no code blocks longer than 5 lines and no file contents; any return longer than about 8,000 characters is reduced to its verdict lines before the next step.
5. **Load references on demand.** Do not open `references/threat-vectors-and-disproof.md` in the coordinator — pass its path when running `--mode deep`; read only the needed brief template from `references/report-and-proofstack-bridge.md`.
6. **Budget limits you can count.** You cannot see your own token counter, so the run is bounded by counts you can keep yourself:
   - **Coordinator steps:** at most `10` tool calls in default `--mode facts` (`<= 2` bundle/judge rounds), and at most `25` tool calls in `--mode deep` (past `20` in deep mode, launch nothing new and finish from held verdicts).
   - **Audit groups:** at most `4` per run (grouping up to ~3–4 related hypotheses per group). Keep `Critical`/`High` severity hints first, then `Medium`; list anything beyond the cap under `Not Evaluated (Budget)` with its `path:line`.
   - **Concurrency:** in `--mode facts`, bundle-judge groups may run concurrently (up to `3` waves, skipping `cached: true` hits). In `--mode deep`, at most `4` `security-scout` (`readOnly`) at a time, and at most `3` `security-auditor` (`highTier`, `2` after any `429`).

   Steps, new tokens and estimated cost are measured after the run by `/telemetry` against the budgets in `src/roles.json` (`coordinatorBudget` and `roles.<name>.budget`, reported as `budgetStatus`), not by the coordinator.

---

## Subagent Roster

| Role | Agent | Tier | Responsibility | Access |
| :--- | :--- | :--- | :--- | :--- |
| **Security Scout** | `security-scout` | `readOnly` | Parallel threat-surface & domain hunter producing `path:line` candidate hypotheses | Strictly read-only |
| **Adversarial Auditor** | `security-auditor` | `highTier` | Attempts to disprove every candidate against the 4-proof rubric before admitting `Confirmed Findings` | Read-only + read-only git/CLI |

There are no built-in fallbacks for these roles (Core Principle 7). A harness that has subagents but cannot launch a role is a broken install: stop and report it.

Only if the active harness has no subagents at all, execute the exact same phases sequentially in single-thread mode while enforcing the 4-proof disproof checklist before writing the report. In single-thread mode the Coordinator Context Discipline still applies in spirit: read `path:line` ranges (about ±40 lines), never whole files, and after each hypothesis keep only its verdict line.

---

## Workflow

### Phase 1 — Scope & Single-Step Zero-Token Preflight (`--mode facts` Default)

0. **Conversation Preflight (prior history multiplies cost):** every step re-sends the whole conversation, so the same audit costs several times more at the end of a long chat than in a fresh one. Before anything else, look at this conversation:
   - **Fresh chat, or only short exchanges so far:** continue.
   - **Long chat with earlier work (other tasks, many tool calls, large files already read) and a full-repo audit requested:** stop and recommend starting `/security-audit` in a new chat, or compacting this conversation first if the harness offers a compaction command, then rerun. Continue in this chat only upon explicit confirmation.
   - **Long development chat and no explicit scope:** default to a diff audit against the integration branch (for example `--diff develop`) instead of the full repository, and say so in the report.
1. **Determine Audit Scope & Mode:**
   - **Mode:** `--mode facts` by default; switch to `--mode deep` only when the operator passes `--mode deep`.
   - **Scope:** full tracked workspace by default, or `--diff <baseRef>` (e.g., `--diff develop` or `--diff HEAD`) / `--path <slice>` when targeted.
2. **Run Single-Step `preflight` (`0` LLM tokens):**
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs preflight --json
   ```
   *(Add `--diff <baseRef>`, `--path <slice>`, or `--cache-dir <dir>` outside the repo as needed.)*
   If the workspace or diff shows zero suspicious facts (`fsOps` unchecked ops, parity drift, unguarded `dictLookups`, `shell:true`/`shell-string` execs, exposed CI workflow inputs) and zero non-fixture pointers in `--mode facts`, skip spawning subagents and proceed directly to the clean report + telemetry in Phase 4.

### Phase 2 — Hypothesis Generation & Closed Evidence Bundling (`--mode facts`)

From the `preflight` JSON tables + top-level documented invariants only (without opening source files in the coordinator):
1. Propose concise candidate hypotheses (`HYP-01..HYP-N`) pointing to concrete `path:start-end` ranges, grouping into at most `4` batches.
2. Package all cited ranges in **1 CLI call** (`0` LLM tokens):
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs bundle --request <req.json> --context 25 --json
   ```
   *(If `--cache-dir <dir>` was supplied, hypotheses returned with `cached: true` reuse `cachedVerdict` and are omitted from judge prompts.)*

### Phase 3 — Closed-Bundle Adjudication & Citation Verification

- **In `--mode facts` (Default):**
  1. Pass each uncached bundle hypothesis group to `security-auditor` using Template `2b` (*Closed-Bundle Judge Brief*) in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md) — or adjudicate directly in 1 turn in single-thread harnesses — **without exploratory `Grep`/`Read`/`Bash` search loops**.
  2. Enforce the **4-Proof Rule** on every candidate (below). If a judge returns `needRanges` for missing caller context, run one follow-up `bundle` call (`<= 2` rounds max) and adjudicate from the expanded snippets.
  3. Mechanically verify every citation against disk before writing the final report:
     ```bash
     node skills/security-audit/scripts/audit-scan.mjs validate-verdicts --verdicts <verdicts.json> --bundle <bundle.json> --json
     ```
     *(Pass `--cache-dir <dir>` when reusing a cache outside the repo so validated verdicts are saved by `bundleSha256`.)*

- **In `--mode deep` (Opt-In Exploratory Mode Only):**
  1. **Deep Sweep (`security-scout`):** Partition the audit into 1–4 orthogonal slices across the seven domains ([references/threat-vectors-and-disproof.md](references/threat-vectors-and-disproof.md)) and spawn up to `4` `security-scout` agents concurrently using Template `1` in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md) (fetch slice pointers via `scan --path <slice> --exclude-fixtures --compact --max-pointers 20 --json` if omitted from `preflight`).
  2. **Adversarial Disproof Waves (`security-auditor`):** Group pointers + scout hypotheses by shared mechanism (at most `4` groups, `<= 3–4` hypotheses/group; batch `likelyFixture: true` pointers into one fast-disproof group), spawn `security-auditor` waves (`<= 3` concurrent, `2` after any `429`) using Template `2` in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md). On `429`/timeout, wait via harness timer/backoff (`30s`, `60s`, `120s`; never shell `sleep`) and relaunch only the failed group.

Enforce the **Mandatory 4-Proof Rule** in every mode:

1. **Proof 1 (`path:line` Evidence Chain):** Source (`path:line`) → propagation/state transition (`path:line`) → vulnerable sink or violated invariant (`path:line`).
2. **Proof 2 (Guard / Sanitizer Falsification Check):** Inspect callers, schemas, regexes, argument arrays, and OS/runtime guards. If an existing guard blocks the path, mark **REFUTED** and drop it from findings.
3. **Proof 3 (Concrete Static Trigger Trace & Realistic Severity):** Exact input or state transition sequence violating the invariant, ranked `Critical`, `High`, `Medium`, or `Low`.
4. **Proof 4 (Root-Cause Remediation & Falsifiable `LAW-XX`):** Minimal `ownedFiles` target and regression-test invariant (`lawFiles`).

Classify every evaluated hypothesis into exactly one bucket:
- **`Confirmed Findings`:** Passed all 4 proofs in repository code.
- **`External Trust Assumptions`:** Has `path:line` in code, but exploitability depends on external infrastructure/settings outside git (never counted as a confirmed bug).
- **`Refuted Hypotheses`:** Disproved during Phase 3 (omit noisy details; report total refuted count and 1-line summary of verified defenses).

### Phase 4 — Final Security Audit Report & Telemetry (Read-Only)

1. **Generate Proofstack Bugfix Blueprints (Stdout Only, Zero Disk Writes):**
   For each `Critical` or `High` (and actionable `Medium`) confirmed finding, validate its disjoint `lawFiles` vs. `ownedFiles` blueprint via:
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs blueprint --id SEC-01 --title "<short-title>" --law-file "<regression-test-path>" --owned-file "<source-path>" --invariant "<falsifiable-LAW-01>" --json
   ```
2. **Collect Model & Token Telemetry:**
   Run `node skills/telemetry/scripts/telemetry.mjs report` (passing `--transcript "<path>"` when exposed by the active harness) to record declared vs. observed models and token consumption.
3. **Present the Final Security Audit Report:** Output the structured report from [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md), masking any sensitive values (`<REDACTED_SECRET>`, `<HOME>/...`).

### Phase 5 (Optional — Approval Gate Required) — Handoff to `/proofstack` `bugfix`

**STOP after Phase 4.** Do not edit files or write `.proofstack/*.spec.json` unless the operator explicitly approves remediating specific finding IDs (e.g. `SEC-01`, `SEC-02`):

- **Single Confirmed Finding Approved:** Transition directly into `/proofstack` (`playbooks/bugfix.md`):
  1. Have `lawgiver` author the failing regression test in `lawFiles` and verify the **Pre-Freeze Red Check** (test FAILS on current vulnerable code).
  2. Write `.proofstack/<taskId>.spec.json` from the Phase 4 blueprint and freeze via `node skills/proofstack/scripts/gate.mjs init-laws --from-spec .proofstack/<taskId>.spec.json --json`.
  3. Delegate the bounded root-cause fix in `ownedFiles` to `worker-lite` (`max 3` gate retries) and seal with `formal-auditor` (`check-receipt`).
- **Multiple Confirmed Findings with Disjoint `ownedFiles` Approved:** Transition into `/orchestrator` **Law-Guided Waves**, scheduling parallel `bugfix` units per wave and verifying cross-module integration at Phase 4.

---

## Reference Map

- Threat domains, protocol-bypass patterns, and 4-proof adversarial rubric: [references/threat-vectors-and-disproof.md](references/threat-vectors-and-disproof.md)
- Scout/Auditor delegation briefs, Final Audit Report schema, and Proofstack Bugfix Bridge templates: [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md)
