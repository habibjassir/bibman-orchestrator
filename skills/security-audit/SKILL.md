---
name: security-audit
description: Read-only adversarial security and privacy audit workflow. Uncovers design gaps, protocol/state-machine bypasses, code vulnerabilities, injections, authz/permission flaws, secret/workstation-path leaks, and CI/GitHub Actions workflow risks using a 0-token static pre-scanner, parallel scouts, and a strict 4-proof adversarial disproof gate (zero false positives without file:line evidence), with an optional approval-gated bridge to /proofstack bugfix playbooks.
argument-hint: "[full-repo | --diff <git-ref> | target slice/module]"
disable-model-invocation: false
---

# Security Audit — Zero-Token Pre-Scan & Adversarial Disproof

Audit repositories or diffs in **strictly READ-ONLY defensive mode** across architecture, protocol invariants, source code, secrets/privacy, and CI/CD workflows — filtering every candidate through an adversarial disproof pass so **zero unverified findings or `file:line`-free claims** ever enter the final report.

---

## Core Principles

1. **100% Read-Only & Defensive by Default:** Never modify repository files, never write `.proofstack/` artifacts during the audit, and never craft live offensive payloads or probe external targets. Verification is strictly static: source-to-sink dataflow, call-graph inspection, protocol state transitions, and configuration invariants.
2. **Zero-Token Pre-Scan First:** Run `skills/security-audit/scripts/audit-scan.mjs` first (`0` LLM tokens, masked excerpts) to gather deterministic `path:line` candidate pointers for secrets/privacy, `.github/workflows/*.yml` hazards, and dangerous code sinks.
3. **Semantic & Protocol Sweep Second:** Regexes never catch architectural flaws or state-machine bypasses (such as baseline drift, TOCTOU race windows, downgrade paths, or cross-engine inconsistencies). Dedicated `security-scout` passes map trust boundaries and protocol invariants directly.
4. **Adversarial Disproof Gate (4-Proof Rule):** Every candidate pointer or scout hypothesis is treated as **false until proven**. `security-auditor` attempts to refute each candidate by checking callers, types, allowlists, and guards. Survivors require all 4 proofs; refuted items are dropped (recording only their count), and external infrastructure assumptions are isolated into `External Trust Assumptions`.
5. **Approval-Gated Bridge to `/proofstack` (`bugfix`):** Every confirmed finding ships with a structured **Proofstack Bugfix Blueprint**, but remediation starts **only** after explicit operator approval at the end of the report.

---

## Subagent Roster

| Role | Custom Agent | Tier | Fallback Built-in Type | Responsibility | Access |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Security Scout** | `security-scout` | `readOnly` | `Explore` | Parallel threat-surface & domain hunter producing `path:line` candidate hypotheses | Strictly read-only |
| **Adversarial Auditor** | `security-auditor` | `highTier` | `general-purpose` (read-only prompt) | Attempts to disprove every candidate against the 4-proof rubric before admitting `Confirmed Findings` | Read-only + read-only git/CLI |

If subagents are unavailable in the active harness, execute the exact same phases sequentially in single-thread mode while enforcing the 4-proof disproof checklist before writing the report.

---

## Workflow

### Phase 1 — Scope & Zero-Token Deterministic Pre-Scan (Read-Only)

1. **Determine Audit Scope:**
   - **Full repository audit (default):** all tracked workspace files.
   - **Branch / PR diff audit:** pass `--diff <baseRef>` (for example `--diff develop` or `--diff HEAD`) when `$ARGUMENTS` targets recent changes.
2. **Run Deterministic Pre-Scanner:**
   ```bash
   node skills/security-audit/scripts/audit-scan.mjs scan --json
   ```
   *(Or `node skills/security-audit/scripts/audit-scan.mjs scan --diff <baseRef> --json` for diff-scoped audits.)*
3. **Map Trust Boundaries:** Identify external inputs (CLI flags, files/manifests, HTTP/RPC payloads, environment variables, git state, CI event payloads) and security invariants promised by documentation or specs.

### Phase 2 — Parallel Threat & Domain Sweeps (`security-scout`, Read-Only)

Partition the audit into 1–4 orthogonal slices across the seven target domains (see [references/threat-vectors-and-disproof.md](references/threat-vectors-and-disproof.md)) and spawn `security-scout` agents concurrently using the template in [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md):

1. **Design Gaps & Protocol / State-Machine Bypasses:** Invariant desynchronization across modules/engines, downgrade attacks, TOCTOU / race conditions, unanchored hashes, history/state rewrites, incomplete rollout across multi-engine ports.
2. **Injections & Dangerous Sinks:** Command/argument/flag injection (`-flag` confusion, shell interpolation), path traversal / symlink escapes, SQL/HTML/template injection, unsafe deserialization, ReDoS on untrusted regexes.
3. **Permissions, AuthN/AuthZ & Sandbox Boundaries:** Missing or bypassable access checks, overly broad tool/filesystem permissions, privilege escalation across subagent or tenant boundaries.
4. **Secrets, Privacy & CI/Workflow Supply Chain:** Committed tokens/keys (always masked!), leaked developer workstation paths (`<HOME>/...`), personal emails/identifiers, `.github/workflows/*.yml` `pull_request_target` checkouts, `${{ ... }}` script injection in `run:`, excessive `permissions:`, and unpinned third-party actions.

### Phase 3 — Adversarial Disproof Gate (`security-auditor`, High-Tier Read-Only)

Pass all pre-scan pointers and scout hypotheses to `security-auditor` using [references/report-and-proofstack-bridge.md](references/report-and-proofstack-bridge.md). Enforce the **4-Proof Rule** on every candidate:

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
