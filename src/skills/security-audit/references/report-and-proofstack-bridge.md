# Delegation Briefs, Final Audit Report & Proofstack Bugfix Bridge

Use these self-contained templates across `/security-audit` phases. Never include unmasked secrets or raw workstation usernames in any brief or report.

---

## 1. Security Scout Brief (`security-scout` / `Explore`)

```markdown
You are executing a strictly READ-ONLY security surface & threat sweep for one slice of the repository. Do not modify any files or run offensive probes.

## Audit Scope & Slice
- **Mode:** `<full-repo | diff against <baseRef>>`
- **Assigned Directories / Files:** `<explicit slice>`
- **Assigned Threat Domains:** `<subset of Design/Protocol, Injections, Permissions, Secrets/Privacy, CI/Workflows>`
- **0-Token Pre-Scan Pointers in Your Slice:**
  `<paste the compact pointers from audit-scan.mjs scan --path <slice> --exclude-fixtures --compact --max-pointers 20 --json, or "None">`
- **Reading & Return Budget:** locate matching files and search with line numbers first, read cited ranges (~±40 lines; open a whole file only if under ~300 lines), and return at most ~2,000 tokens with code snippets of 5 lines or fewer.

## Instructions
1. Trace trust boundaries, untrusted inputs, state transitions, and security invariants in your slice.
2. For each pre-scan pointer and any deeper design/protocol flaw you uncover, trace callers and upstream guards directly.
3. Mask any secret token (`<REDACTED_SECRET>`) or workstation path (`<HOME>/...`).

## Required Return Format
- **Trust Boundaries Mapped:** `path:line` — `<input source & expected invariant>`
- **Candidate Hypotheses (for Adversarial Disproof):**
  - `HYP-XX` `[Critical|High|Medium|Low]`:
    - **Source → Sink Chain:** `path/a:line` → `path/b:line` → `path/c:line`
    - **Claimed Flaw:** `<concise technical mechanism>`
    - **Upstream Guards Checked:** `<guards seen at path:line, or "None found">`
- **External Trust Assumptions:** `path:line` — `<infra/config assumption outside git, or "None">`
```

---

## 2. Adversarial Security Auditor Brief (`security-auditor` / Read-Only High-Tier)

```markdown
You are the independent High-Tier Adversarial Security Auditor. Operate strictly READ-ONLY. Your goal is to DISPROVE weak or false-positive hypotheses so only 100% evidence-backed findings survive.

## Inputs
- **Audit Scope:** `<full-repo | diff against <baseRef>>`
- **Your Hypothesis Group (only these, at most ~3–4):** `<HYP-XX, HYP-YY: each with its path:line chain and claimed flaw>`
- **Reading Budget:** read the cited ranges with about ±40 lines of context and search callers with line numbers before opening more; open a whole file only when it is under ~300 lines. Return at most ~1,500 tokens, with code snippets of 5 lines or fewer.

## Mandatory Disproof Steps
For EVERY hypothesis in your group:
1. Read the exact cited lines and callers directly.
2. Apply the 4-Proof Rule:
   - Proof 1: Unbroken `path:line` source → propagation → sink/invariant chain.
   - Proof 2: Verify no upstream guard, allowlist, argument-array separation, or type check neutralizes it.
   - Proof 3: Construct a concrete static trigger trace (never execute live attacks) and calibrate severity.
   - Proof 4: Define minimal `ownedFiles` root-cause fix and falsifiable `LAW-01` regression invariant.
3. Classify as `CONFIRMED`, `EXTERNAL_ASSUMPTION`, or `REFUTED`.

## Required Return Format
- **Verdict:** `CLEAN` | `FINDINGS_CONFIRMED`
- **Adversarial Filtering Summary:** `<N evaluated: X confirmed, Y external assumptions, Z refuted>`
- **Confirmed Findings (Ranked by Severity):**
  - `SEC-01` `[Critical|High|Medium|Low]` — `<Title>`
    - **Evidence Chain:** `path:line` → `path:line`
    - **Guard Verification:** `<why existing checks at path:line fail to block it>`
    - **Static Trigger Trace:** `<exact input or protocol sequence>`
    - **Remediation & Regression Law (`LAW-01`):** `ownedFiles=[...]`, `lawFiles=[...]`, invariant=`<statement>`
- **External Trust Assumptions:** `<bullets with path:line, or "None">`
- **Refuted Hypotheses Trail:** `<1-line summary per refuted group explaining which guard at path:line neutralized it>`
```

---

## 2b. Closed-Bundle Judge Brief (`--mode facts` Default — No Tool Search Loops)

```markdown
You are the strictly READ-ONLY Adversarial Security Auditor adjudicating a pre-packaged evidence bundle (`--mode facts`). Apply the Mandatory 4-Proof Rule strictly from the packaged code below.

## Inputs
- **Audit Scope:** `<full-repo | diff against <baseRef>>`
- **Packaged Evidence Bundle (`audit-scan.mjs bundle` JSON):**
  `<paste hypotheses with bundleSha256 and redacted lines>`

## Instructions
1. Do NOT call `Read`, `Grep`, `Glob`, or `Bash` to explore the repo. Judge strictly from the packaged `lines` above.
2. For each hypothesis in the bundle, verify all 4 Proofs (`path:line` evidence chain, upstream guard falsification check, static trigger trace, minimal `ownedFiles`/`lawFiles` remediation) using only real `file` and `line` numbers present in the bundle.
3. If an essential caller/guard range is missing from the bundle, mark that item temporarily under `needRanges` (at most 1 follow-up round).

## Required Compact JSON Return (`validate-verdicts` compatible, <= 800 tokens)
{
  "verdicts": [
    {
      "id": "HYP-01",
      "bundleSha256": "<64-hex from bundle>",
      "status": "CONFIRMED | REFUTED | EXTERNAL_ASSUMPTION",
      "severity": "Critical | High | Medium | Low",
      "citations": [{ "file": "path/to/file", "line": 42 }],
      "summary": "<concise root cause, guard check, and static trigger>"
    }
  ],
  "needRanges": [
    { "id": "HYP-02", "ranges": [{ "file": "path/to/caller", "startLine": 10, "endLine": 50 }] }
  ]
}
```

---

## 3. Final Security Audit Report (Phase 4 Output)

```markdown
## Security Audit Report

### Executive Verdict
- **Verdict:** `CLEAN` | `FINDINGS_CONFIRMED`
- **Scope Audited:** `<full repository | git diff <baseRef>>` (`<N>` files scanned in 0-token pre-scan)
- **Adversarial Gate Summary:** `<Total Hypotheses>` evaluated → **`<X>` Confirmed** (`<C>` Critical, `<H>` High, `<M>` Medium, `<L>` Low) | **`<Y>` External Trust Assumptions** | **`<Z>` Refuted (Dropped)**

### Confirmed Findings (4-Proof Verified)

#### `SEC-01` · `[Severity]` `<Concise Finding Title>`
- **Category:** `<Design/Protocol Bypass | Injection | Permissions | Secrets/Privacy | CI/Workflow>`
- **Evidence Chain:** `path/to/entry:line` → `path/to/sink:line`
- **Guard Check:** `<exact callers/validators inspected and why they do not prevent the flaw>`
- **Static Trigger & Impact:** `<minimal static input or state sequence and security impact>`
- **Root-Cause Fix:** `<minimal change in ownedFiles>`
- **Proofstack Bugfix Blueprint (`playbook: "bugfix"`):**
  - `taskId`: `sec-01-<slug>`
  - `lawFiles` (failing regression test first): `<path/to/security-regression.test.*>`
  - `ownedFiles` (minimal fix scope): `<path/to/source.*>`
  - `LAW-01`: `<falsifiable security invariant>`

*(If zero findings survive disproof, state `None — all candidate hypotheses were refuted with code evidence.`)*

### External Trust Assumptions (Outside Git)
- `<path:line — external proxy/IAM/CI setting assumption to verify out-of-band, or "None">`

### Not Evaluated (Budget)
- `<hypothesis groups beyond the per-run cap, each with severity hint and path:line, or "None">`

### Adversarial Disproof Summary
- `<Concise count & 1–3 bullets noting key defenses verified at path:line that refuted false positives>`

### Model & Token Telemetry (`node skills/telemetry/scripts/telemetry.mjs report`)
- **High-Tier Coordinator / Auditor:** `declared=<model>` | `observed=<model | UNVERIFIED_BY_HARNESS>`
- **Security Scouts:** `declared=<model>` | `observed=<model | UNVERIFIED_BY_HARNESS>`
- **Token Usage:** `<observed run tokens when transcript is available, plus 0-token pre-scan coverage>`

---
**Optional Proofstack Remediation Gate:** Reply with the finding ID(s) you want remediated (for example `SEC-01` via `/proofstack bugfix`, or `SEC-01, SEC-02` via `/orchestrator` Law-Guided Waves). No repository or `.proofstack/` files have been modified.
```
