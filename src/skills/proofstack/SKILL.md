---
name: proofstack
description: Harness-agnostic formal-first delegation and deterministic verification workflow. Splits work into immutable LAWS (written by a High-Tier role), bounded Low-Inference Work Packets executed by Low-Tier workers under a zero-token deterministic gate (SHA-256 law immutability, strict file ownership, anti-cheat scanning, command proof receipt), and an independent Read-Only formal audit. Use when delegating implementation to lower-quota models, enforcing invariants before coding, or adding deterministic proof gates to /orchestrator waves.
argument-hint: "<goal, playbook (feature|bugfix|refactor|arena), or task description>"
disable-model-invocation: false
---

# Proofstack

Enforce correctness before delegation through **immutable specifications (`LAWS`)**, **low-inference instructions**, **zero-token deterministic verification gates (`PROOF`)**, and **evidence-backed auditing** — across any programming language and any execution harness.

Inspired by two complementary disciplines:
- **Bend-style `LAWS` / `PROOF` separation & low inference:** High-Tier reasoning invests once in explicit, unambiguous contracts, invariants, and frozen checks (`LAWS`). Low-Tier execution iterates rapidly against a mechanical verifier (`PROOF`) without touching the laws or guessing implicit design rules.
- **`pstack`-style playbooks & "Prove It Works":** Every task follows a structured playbook (`feature`, `bugfix`, `refactor`, `arena`), enforces strict anti-slop/anti-cheat hygiene, and requires a fresh, cryptographically bound receipt before completion.

---

## Core Principles

1. **Immutable `LAWS` vs. Mutable `PROOF`:** Specification files (`lawFiles`: frozen tests, property checks, schema/type contracts, invariant assertions) are hashed with SHA-256 before implementation starts. Workers may edit **only** `ownedFiles`. Any change to a `lawFile` fails the deterministic gate immediately (`TAMPERED`).
2. **Low-Inference Work Packets:** Never delegate vague goals to a Low-Tier model. Freeze exact types, function signatures, error semantics, edge cases, and verification commands up front so execution requires zero architectural guesswork.
3. **Zero-Token Deterministic Gate First:** Run `skills/proofstack/scripts/gate.mjs` (or any Protocol v1 engine) to validate law integrity, file ownership, anti-cheat rules, diff budget, and build/test commands *before* spending High-Tier audit tokens.
4. **Bounded Retry Loop (Max 3 Cycles):** A Low-Tier worker iterates locally against `gate.mjs verify` up to **3** attempts using exact deterministic diagnostics. On the 3rd failure or any scope/law blocker, escalate to the High-Tier coordinator.
5. **Fresh Receipt Verification ("Prove It Works"):** Audits are valid only when `gate.mjs check-receipt --expected-laws-sha256 <phase1Sha256>` confirms `status === "VALID"`, `anchorStatus === "ANCHORED"`, and `baselineMode === "baseCommit"` after the final file edit.
6. **Coordinator Scope, Preflight, and No Silent Fallback:** The High-Tier coordinator plans, writes briefs, launches roles, runs the zero-token scripts (`doctor.mjs`, `gate.mjs`), reads reports and decides. It writes no `lawFiles` and no `ownedFiles` itself: those belong to `lawgiver` and `worker-lite`.
   - Before Phase 0, run `node <bundle root>/scripts/doctor.mjs --roles lawgiver,worker-lite,formal-auditor --json` (the plugin folder that holds `skills/`; `.agents/scripts/doctor.mjs` in an `.agents/` install). Run it from the project root, without `cd` into the bundle: the doctor reads the project's `.bibman/models.json` from the folder it runs in. On `INVALID_BUNDLE`, `HARNESS_MISMATCH` or `CONFIG_ERROR`, stop with the doctor's errors and the fix. If the script does not exist, state `Doctor preflight: not available`.
   - The doctor prints each role's model and the layer it came from: `--models role=model` when the request names one, then the project's `.bibman/models.json`, then the bundle. When a row says `launch it with model "<m>"`, pass that model on every launch of that role. Report every `WARNING` line. Never choose models on your own.
   - If a role fails to launch, stop and report the role, the exact error, the likely cause and the fix, then ask whether to run again. Never relaunch the work on `general-purpose` or another agent type or model.
   - Read `references/harness-notes.md` once, before the preflight: it says how this bundle's harness launches the roles. Where the bundle installs a guard hook (Claude Code), the preflight also starts the run guard hook. It blocks roles the preflight did not declare, coordinator edits outside `.bibman/`, `git` or `gh` typed by the coordinator, and `worker-lite` edits outside `ownedFiles` or to a law file. End the run after the final report with `node <bundle root>/scripts/doctor.mjs --end-run`.

---

## Abstract Role Tiers (Harness-Agnostic)

| Role | Tier | Responsibility | Write Scope |
| :--- | :--- | :--- | :--- |
| **Lawgiver** | `High-Tier` | Selects playbook, writes `lawFiles`, freezes `.laws.json`, drafts Low-Inference Work Packet | `lawFiles` + `.proofstack/*.laws.json` only |
| **Worker-Lite** | `Low-Tier` | Implements solution inside `ownedFiles`, iterates against `gate.mjs verify` (max 3 cycles) | `ownedFiles` only |
| **Formal Auditor** | `High-Tier` (`Read-Only`) | Runs `gate.mjs check-receipt`, audits diff & laws for vacuous proofs, over-mocking, security, and slop | Strictly read-only |

For concrete mappings to Claude Code subagents, Open Agent Skills runners, or single-thread model switching, see [references/harness-adapters.md](references/harness-adapters.md).

---

## Rigor Levels (Language-Agnostic)

Choose the highest rigor level supported by the target repository:

| Level | When to Use | What Constitutes `LAWS` | Typical Stack Examples |
| :--- | :--- | :--- | :--- |
| **L1 — Contract & Test Laws** | Any language or legacy codebase | Frozen interface definitions + unit/integration/regression tests written before implementation | JS, Python, Go, Java, Ruby, C#, PHP |
| **L2 — Strict Types + Property Laws** | Typed or property-testable modules | Strict compiler settings (no escape hatches) + property-based / invariant / state-machine tests | TS (`strict`), Rust, Python (`mypy`/`hypothesis`), TS (`fast-check`), Rust (`proptest`) |
| **L3 — Native Formal Checker** | Proof-oriented or verified subsystems | Formal specifications checked mechanically by a theorem prover or model checker | Bend 2 (`LAWS.bend`/`PROOF.bend`), Lean, Kani, Verus, TLA+ |

See [references/bend-laws-guide.md](references/bend-laws-guide.md) for patterns on writing strong, non-vacuous `LAWS` across languages.

---

## Workflow

### Phase 0 — Triage & Playbook Selection

1. **Select Playbook:** Match the request to one playbook in `playbooks/`:
   - New module, endpoint, or capability → [playbooks/feature.md](playbooks/feature.md)
   - Defect or regression fix → [playbooks/bugfix.md](playbooks/bugfix.md)
   - Behavior-preserving cleanup or restructuring → [playbooks/refactor.md](playbooks/refactor.md)
   - High-uncertainty algorithm or competing low-cost implementations → [playbooks/arena.md](playbooks/arena.md)
2. **Select Anti-Cheat Profiles:** Pick `"generic"` plus language profile(s) (`typescript`, `javascript`, `python`, `rust`, `go`, `java`). Inspect supported rules with:
   ```bash
   node skills/proofstack/scripts/gate.mjs profiles --json
   ```
3. **Ensure Clean Baseline:** Confirm `.proofstack/` is ignored by git (`.gitignore`) and no unrelated dirty changes pollute `git status`.

### Phase 1 — Law Freeze (`High-Tier` / `lawgiver`)

1. **Author `lawFiles`:** Write or designate the immutable specification, contract, and test files required by the selected playbook (for example, a failing regression test in `bugfix`, or baseline characterization tests in `refactor`). Uncommitted `lawFiles` remain valid as long as their frozen SHA-256 stays intact; committing them before `init-laws` is optional good practice.
2. **Enforce Disjoint Boundaries:** Partition files so `lawFiles` and `ownedFiles` have **zero overlap**.
3. **Freeze Manifest:** Write a spec JSON (e.g. `.proofstack/<taskId>.spec.json`) and freeze hashes via the deterministic gate:
   ```bash
   node skills/proofstack/scripts/gate.mjs init-laws --from-spec .proofstack/<taskId>.spec.json --json
   ```
   This generates `.proofstack/<taskId>.laws.json` containing SHA-256 digests of every `lawFile` and anchors `baseCommit` (`git rev-parse HEAD`, or `null` on an unborn repository). Save the returned `lawsManifestSha256` in coordinator memory (never in a workspace file) so later phases guard against manifest rewriting.
4. **Draft Low-Inference Work Packet:** Build the self-contained brief using [references/work-packet-templates.md](references/work-packet-templates.md). If the task modifies critical architecture or public APIs, pause for explicit approval before Phase 2.

### Phase 2 — Bounded Deterministic Loop (`Low-Tier` / `worker-lite`)

1. **Delegate Execution:** Pass the frozen `.proofstack/<taskId>.laws.json` path, `lawsManifestSha256`, and the Low-Inference Work Packet to `worker-lite`.
2. **Closed-Loop Iteration (Max 3 Attempts):**
   - Worker edits **only** files listed in `ownedFiles`.
   - Worker runs:
     ```bash
     node skills/proofstack/scripts/gate.mjs verify --laws .proofstack/<taskId>.laws.json --expected-laws-sha256 <lawsManifestSha256>
     ```
   - On `GATE_FAILED` (exit code `1`), worker reads the deterministic shield failure (`lawsIntegrity`, `ownership`, `antiCheat`, or `commands`) and fixes it directly.
   - On exit code `0` (`ALL_LAWS_HOLD`), worker stops and returns the structured Worker-Lite Report pointing to `.proofstack/<taskId>.proof.json`.
3. **Escalation Rule:** If the worker hits attempt `3` without `ALL_LAWS_HOLD`, or discovers an unowned file or frozen law must change (`Status: BLOCKED`), stop Low-Tier retries immediately and return control to `High-Tier` (`lawgiver`) to adjust the spec or split the task.

### Phase 3 — Independent Formal Audit (`High-Tier` / `formal-auditor`, Read-Only)

1. **Cryptographic Freshness & Anchor Check (Mandatory First Step):**
   Pass the original `lawsManifestSha256` from Phase 1 out-of-band:
   ```bash
   node skills/proofstack/scripts/gate.mjs check-receipt --laws .proofstack/<taskId>.laws.json --proof .proofstack/<taskId>.proof.json --expected-laws-sha256 <lawsManifestSha256> --json
   ```
   Reject immediately (`REJECTED`) if `status !== "VALID"`, `anchorStatus !== "ANCHORED"`, or `baselineMode !== "baseCommit"` (legacy `legacy-HEAD` receipts must never be sealed).
2. **Semantic & Anti-Slop Audit:** Inspect the real `git diff <baseCommit>` (using `baseCommit` from the verified `.laws.json`, or `4b825dc642cb6eb9a060e54bf8d69288fbee4904` if `null`) and `lawFiles` directly to catch what regexes and exit codes cannot:
   - **Vacuous proofs:** tests modified in spirit via helper stubs, trivial assertions (`expect(true).toBe(true)`), or over-mocking the system under test.
   - **Law coverage gaps:** unstated boundary cases, missing negative tests, or silent error swallowing.
   - **Slop & security:** redundant abstractions, dead code, injection/auth flaws, leaked local paths or secrets.
3. **Disposition:**
   - Emit `SEALED` if the receipt is `VALID` and all semantic checks pass. Present the Final Sealed Report.
   - Emit `REJECTED` with concrete findings (or new `LAW-XX` requirements) and route back to Phase 1 or Phase 2.
4. **Cleanup:** Remove ephemeral `.proofstack/<taskId>.*` artifacts if no longer needed (keep `.gitignore` entry intact).

---

## Composing with `/orchestrator`

For multi-module tasks spanning multiple waves, `/proofstack` plugs directly into `/orchestrator`:
- **Phase 2 (Orchestrator Plan):** `lawgiver` freezes per-wave `.laws.json` manifests alongside frozen Interface Contracts and disjoint `ownedFiles`.
- **Phase 3 (Orchestrator Waves):** Each Work Unit runs as a `worker-lite` bounded by its own `verify --laws` gate (or `worktree` isolation when parallel units share build state).
- **Phase 4 (Orchestrator Quality Gate):** `formal-auditor` checks `check-receipt` for every Work Unit alongside the integrated deterministic checks and `reviewer`.

---

## Protocol v1 & Multi-Engine Compatibility

The JSON manifests, CLI flags, exit codes (`0` pass, `1` gate fail, `2` config error), and `workspaceFingerprint` algorithm are standardized in [references/protocol-v1.md](references/protocol-v1.md). Any compliant engine (Node.js 18+ default, TypeScript, or Rust) can replace `node skills/proofstack/scripts/gate.mjs` drop-in.

---

## Reference Map

- Protocol v1 CLI & JSON schema specification: [references/protocol-v1.md](references/protocol-v1.md)
- Writing Bend-inspired `LAWS` & preventing vacuous proofs: [references/bend-laws-guide.md](references/bend-laws-guide.md)
- Low-inference prompts & report templates: [references/work-packet-templates.md](references/work-packet-templates.md)
- Harness & model-provider adapters: [references/harness-adapters.md](references/harness-adapters.md)
- Playbooks: [feature.md](playbooks/feature.md), [bugfix.md](playbooks/bugfix.md), [refactor.md](playbooks/refactor.md), [arena.md](playbooks/arena.md)
