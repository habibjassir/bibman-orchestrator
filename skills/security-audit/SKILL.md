---
name: security-audit
description: Read-only adversarial security and privacy audit workflow. Uncovers design gaps, protocol/state-machine bypasses, code vulnerabilities, injections, authz/permission flaws, secret/workstation-path leaks, and CI/GitHub Actions workflow risks using a 0-token static pre-scanner, parallel scouts, and a strict 4-proof adversarial disproof gate (zero false positives without file:line evidence), with an optional approval-gated bridge to /proofstack bugfix playbooks.
argument-hint: "[full-repo | --diff <git-ref> | --mode facts|deep | target slice/module]"
disable-model-invocation: false
---

# Security Audit — Zero-Token Pre-Scan & Adversarial Disproof

Audit repositories or diffs in **strictly READ-ONLY defensive mode** across architecture, protocol invariants, source code, secrets/privacy, and CI/CD workflows — filtering every candidate through an adversarial disproof pass so **zero unverified findings or `file:line`-free claims** ever enter the final report.

---

## Execution Modes (`--mode facts` vs `--mode deep`)

- **`--mode facts` (Fast Facts Pipeline — low token budget):**
  1. Run `node skills/security-audit/scripts/audit-scan.mjs facts --json` (add `--diff <git-ref>` for PRs, or `--cache-dir <dir>` outside git to reuse per-file SHA-256 facts). Extracts filesystem symlink-awareness, cross-module field parity divergences, and unguarded dictionary lookups (`0` LLM tokens).
  2. Run `node skills/security-audit/scripts/audit-scan.mjs scan --summary --json` (and compact per-slice pointers when needed).
  3. Generate candidate hypotheses from the compact tables + documented invariants (no source-reading tool loops).
  4. Package exact line ranges via `node skills/security-audit/scripts/audit-scan.mjs bundle --request <req.json> --json` (or `--range <file:start-end>`), judge each closed evidence bundle (`<= 2` evidence rounds), and verify citations mechanically with `node skills/security-audit/scripts/audit-scan.mjs validate-verdicts --verdicts <file.json> --json`.
- **`--mode deep` (Exploratory Scout + Auditor Waves):**
  Runs the bounded Phases 1–4 subagent workflow below to hunt for novel vulnerability classes not yet covered by deterministic extractors; graduate newly discovered classes into `skills/security-audit/scripts/facts.mjs`.

---

## Core Principles

1. **100% Read-Only & Defensive by Default:** Never modify repository files, never write `.proofstack/` artifacts during the audit, and never craft live offensive payloads or probe external targets. Verification is strictly static: source-to-sink dataflow, call-graph inspection, protocol state transitions, and configuration invariants.
2. **Zero-Token Pre-Scan First:** Run `skills/security-audit/scripts/audit-scan.mjs` first (`0` LLM tokens, masked excerpts) to gather deterministic `path:line` candidate pointers for secrets/privacy, `.github/workflows/*.yml` hazards, and dangerous code sinks.
3. **Semantic & Protocol Sweep Second:** Regexes never catch architectural flaws or state-machine bypasses (such as baseline drift, TOCTOU race windows, downgrade paths, or cross-engine inconsistencies). Dedicated `security-scout` passes map trust boundaries and protocol invariants directly.
4. **Adversarial Disproof Gate (4-Proof Rule):** Every candidate pointer or scout hypothesis is treated as **false until proven**. `security-auditor` attempts to refute each candidate by checking callers, types, allowlists, and guards. Survivors require all 4 proofs; refuted items are dropped (recording only their count), and external infrastructure assumptions are isolated into `External Trust Assumptions`.
5. **Approval-Gated Bridge to `/proofstack` (`bugfix`):** Every confirmed finding ships with a structured **Proofstack Bugfix Blueprint**, but remediation starts **only** after explicit operator approval at the end of the report.
6. **Lean Coordinator (Context Is Paid on Every Step):** Every coordinator step re-sends its whole context, so cost grows with *steps × context size*. The coordinator orchestrates and decides; subagents read code. See [Coordinator Context Discipline](#coordinator-context-discipline-token-budget).

---

## Coordinator Context Discipline (Token Budget)

These rules bind the coordinator (the top-level workflow running this skill). They do not weaken the 4-proof rule: verification happens inside isolated auditor windows, not in the coordinator's.

1. **Never read source code in the coordinator.** Never open or read source files under the audited slices, and run no full `git diff`. The coordinator may read only this skill's files, the pre-scan summary (`scan --summary`) and capped compact per-slice pointer lists, and the project's top-level security docs, each at most ~200 lines. Anything deeper goes into a scout or auditor brief as a `path:line` range.
2. **Never re-verify a subagent's result in the coordinator.** If a verdict looks wrong, launch one new auditor for that hypothesis with the doubt stated; do not open the files yourself.
3. **Keep subagent returns compact.** Briefs demand the structured formats in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md), with no code blocks longer than 5 lines and no file contents. Judge length by what you can count: a return longer than about 8,000 characters (roughly 150 lines, ~2,000 tokens) is cut down to its verdict lines before the next step.
4. **Load references on demand.** Do not open `references/threat-vectors-and-disproof.md` in the coordinator — pass its path to scouts and auditors so they read it inside their isolated windows; read only the needed brief template from `references/report-and-proofstack-bridge.md`.
5. **Budget limits you can count.** You cannot see your own token counter, so the run is bounded by counts you can keep yourself:
   - **Coordinator steps:** at most 25 tool calls for the whole audit. Keep a running count; past 20, launch nothing new and finish from the verdicts you hold.
   - **Audit groups:** at most 4 per run (grouping up to ~3–4 related hypotheses per group). If the scouts and the pre-scan yield more, keep the groups with `Critical`/`High` severity hints first, then `Medium`; list the rest in the report under `Not Evaluated (Budget)` with their `path:line`.
   - **Concurrency:** at most 4 `security-scout` (read-only tier) at a time, and at most 3 `security-auditor` (high tier) at a time, 2 if this run has already hit a `429`. Launch auditors in waves; start the next wave when one finishes.
   - **Return size:** rule 3 above.

   The share of the context window actually used is measured after the run by telemetry (`coordinatorBudget.maxAvgContextTokens` in `adapters/presets.json`, reported as `budgetStatus: OVER_BUDGET`), not by the coordinator.

---

## Subagent Roster

| Role | Custom Agent | Tier | Fallback Built-in Type | Responsibility | Access |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Security Scout** | `security-scout` | `readOnly` | `Explore` | Parallel threat-surface & domain hunter producing `path:line` candidate hypotheses | Strictly read-only |
| **Adversarial Auditor** | `security-auditor` | `highTier` | `general-purpose` (read-only prompt) | Attempts to disprove every candidate against the 4-proof rubric before admitting `Confirmed Findings` | Read-only + read-only git/CLI |

If subagents are unavailable in the active harness, execute the exact same phases sequentially in single-thread mode while enforcing the 4-proof disproof checklist before writing the report. In single-thread mode the Coordinator Context Discipline still applies in spirit: read `path:line` ranges (about ±40 lines), never whole files, and after each hypothesis keep only its verdict line.

---

## Workflow

### Phase 1 — Scope & Zero-Token Deterministic Pre-Scan (Read-Only)

0. **Conversation Preflight (prior history multiplies cost):** every step re-sends the whole conversation, so the same audit costs several times more at the end of a long chat than in a fresh one. Before anything else, look at this conversation:
   - **Fresh chat, or only short exchanges so far:** continue.
   - **Long chat with earlier work (other tasks, many tool calls, large files already read) and a full-repo audit requested:** stop and recommend starting `/security-audit` in a new chat, or compacting this conversation first if the harness offers a compaction command, then rerun. Continue in this chat only upon explicit confirmation.
   - **Long development chat and no explicit scope:** default to a diff audit against the integration branch (for example `--diff develop`) instead of the full repository, and say so in the report.
1. **Determine Audit Scope:**
   - **Full repository audit (default):** all tracked workspace files.
   - **Branch / PR diff audit:** pass `--diff <baseRef>` (for example `--diff develop` or `--diff HEAD`) when `$ARGUMENTS` targets recent changes.
2. **Run Deterministic Pre-Scanner in summary mode** (counts per directory slice and severity, no excerpts, bounded size on any repository):
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs scan --summary --json
   ```
   *(Add `--diff <baseRef>` for diff-scoped audits.)* Detailed non-fixture pointers are fetched per slice when writing each scout brief, in compact capped mode:
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs scan --path <slice> --exclude-fixtures --compact --max-pointers 20 --json
   ```
   Pointers marked `likelyFixture: true` (test directories, `*.test.*`, `*.spec.*`) are excluded from scout briefs and routed to the single batched quick-disproof auditor group in Phase 3.
3. **Plan Trust-Boundary Mapping (Do Not Do It Here):** From the file list, the pre-scan JSON and the top-level security docs only, decide which slices hold external inputs (CLI flags, files/manifests, HTTP/RPC payloads, environment variables, git state, CI event payloads) and which documented invariants each slice must uphold. The mapping itself is the scouts' job in Phase 2; write the slice assignments and the invariants to check into their briefs.

### Phase 2 — Parallel Threat & Domain Sweeps (`security-scout`, Read-Only)

Partition the audit into 1–4 orthogonal slices across the seven target domains (see [references/threat-vectors-and-disproof.md](references/threat-vectors-and-disproof.md)) and spawn `security-scout` agents concurrently (at most 4 at a time) using the template in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md):

1. **Design Gaps & Protocol / State-Machine Bypasses:** Invariant desynchronization across modules/engines, downgrade attacks, TOCTOU / race conditions, unanchored hashes, history/state rewrites, incomplete rollout across multi-engine ports.
2. **Injections & Dangerous Sinks:** Command/argument/flag injection (`-flag` confusion, shell interpolation), path traversal / symlink escapes, SQL/HTML/template injection, unsafe deserialization, ReDoS on untrusted regexes.
3. **Permissions, AuthN/AuthZ & Sandbox Boundaries:** Missing or bypassable access checks, overly broad tool/filesystem permissions, privilege escalation across subagent or tenant boundaries.
4. **Secrets, Privacy & CI/Workflow Supply Chain:** Committed tokens/keys (always masked!), leaked developer workstation paths (`<HOME>/...`), personal emails/identifiers, `.github/workflows/*.yml` `pull_request_target` checkouts, `${{ ... }}` script injection in `run:`, excessive `permissions:`, and unpinned third-party actions.

### Phase 3 — Adversarial Disproof Gate (`security-auditor`, High-Tier Read-Only)

**One auditor per hypothesis group, in parallel.** Group the pre-scan pointers and scout hypotheses by shared code path or mechanism (at most ~3–4 hypotheses per group), then spawn one `security-auditor` per group in waves of at most 3 concurrent (2 after any `429`), each with only its group's `path:line` ranges and claims, using the auditor brief in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md). Never send every hypothesis to a single auditor: one large window costs far more than several small ones, and a crash or quota error (`429`) loses only that group.

- **Pre-filter before spawning:** pointers the pre-scanner marks `likelyFixture: true` and values the platform generates (commit SHAs, fixed matrix names) go to one batched auditor group with the instruction to confirm the fixture/generated status and refute quickly, instead of one deep group each. `likelyFixture` is a hint, not a verdict: the batched auditor still confirms each one.
- **Group cap:** at most 4 groups per run (see [Coordinator Context Discipline](#coordinator-context-discipline-token-budget)); lower-priority groups beyond the cap are reported as `Not Evaluated (Budget)`, never silently dropped.
- **On failure (`429`, timeout, crash):** wait with exponential backoff using the harness timer or retry mechanism (for example 30 s, then 60 s, then 120 s; never shell `sleep`), then relaunch only the failed group. Groups that already returned keep their verdicts; never restart Phase 3 from zero.

Enforce the **4-Proof Rule** on every candidate:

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
