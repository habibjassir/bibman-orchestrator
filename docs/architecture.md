# Architecture

Technical overview of how `/orchestrator` and `/proofstack` coordinate multi-module engineering tasks and enforce deterministic verification across languages and execution runners.

---

## 1. System Overview

The repository separates **task coordination** from **correctness enforcement**:

| Layer | Skill / Component | Responsibility |
| :--- | :--- | :--- |
| **Wave Coordination** | `/orchestrator` (`ship.mjs`) | Parallel read-only exploration, dependency-ordered wave scheduling, disjoint `Owned Files`, optional Git worktree isolation, and integration verification. The coordinator plans and decides; commits, pushes, PRs and worktree merges run through the zero-token `ship.mjs` with fixed refusals. The skill text is harness-neutral; each bundle carries `references/harness-notes.md` for its harness (`src/harness-notes/<harness>/<skill>.md`). In the Claude Code bundle, a `PreToolUse` hook (`scripts/bibman-hook.mjs`) enforces this during a run: no undeclared agent types, no coordinator edits outside `.bibman/`, no `git` or `gh` typed by the coordinator ([ADR 003](decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md)). |
| **Formal Guardrails & Delegation** | `/proofstack` | Immutable `LAWS` authoring (`High-Tier`), Low-Inference Work Packets, bounded `Low-Tier` execution (max 3 cycles), zero-token deterministic gate checks, and read-only receipt auditing. |
| **Adversarial Security Audit** | `/security-audit` (`audit-scan.mjs`) | Zero-token static pre-scan (secrets/privacy, CI workflows, code sinks) + parallel `security-scout` domain sweeps + `security-auditor` 4-proof adversarial disproof gate and optional approval-gated bridge to `/proofstack` `bugfix`. |
| **Model & Token Observability** | `/telemetry` (`telemetry.mjs`) | Reconciles declared preset/role models against observed local transcript models (`Antigravity`, `Claude Code`, `Codex`, `Gemini CLI`) and separates real transcript tokens from progressive-disclosure offline overhead (`L0`–`L4`). Reports new tokens and an estimated cost per run from the dated price table `src/skills/telemetry/pricing.json`, and checks budgets (schema v2, [ADR 002](decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md)). Its workflow signals attribute steps to activities, flag scope breaches and missing zero-token engine calls, and report review verdicts ([ADR 003](decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md)). |
| **Deterministic Gate Engine** | Protocol v1 (`gate.mjs` / alternatives) | Mechanical enforcement of law integrity, file ownership, anti-cheat rules, command execution, and cryptographic workspace receipts. |

Both skills work independently or compose together via **Law-Guided Waves**, where `/orchestrator` schedules parallel waves and `/proofstack` locks per-unit `LAWS` and gates every worker output.

---

## 2. Proofstack Execution Model

```text
[Phase 0: Triage]
   └── Select playbook (`feature`, `bugfix`, `refactor`, `arena`) & anti-cheat profile(s)
          │
          ▼
[Phase 1: Law Freeze — High-Tier (`lawgiver`)]
   ├── Author immutable `lawFiles` (contracts, property/regression/characterization tests)
   ├── Run `init-laws --from-spec` ─▶ `.proofstack/<taskId>.laws.json` (SHA-256 frozen)
   └── Emit Low-Inference Work Packet (explicit signatures, invariants, disjoint `ownedFiles`)
          │
          ▼
[Phase 2: Bounded Loop — Low-Tier (`worker-lite`, max 3 attempts)]
   └── Edit ONLY `ownedFiles` ─▶ `verify --laws .proofstack/<taskId>.laws.json`
                                    ├── Exit 1 (`GATE_FAILED`) ─▶ Fix exact shield diagnostic
                                    └── Exit 0 (`ALL_LAWS_HOLD`) ─▶ `.proofstack/<taskId>.proof.json`
          │
          ▼
[Phase 3: Independent Audit — High-Tier Read-Only (`formal-auditor`)]
   ├── Run `check-receipt --laws ... --proof ...` ─▶ Must return `VALID`
   └── Inspect `git diff HEAD` & `lawFiles` for vacuous proofs, security, and slop ─▶ `SEALED` / `REJECTED`
```

---

## 3. The Four Deterministic Shields

Every Protocol v1 gate engine evaluates four sequential shields during `verify`:

1. **`lawsIntegrity` (`INTACT` | `TAMPERED`):** Compares raw-byte SHA-256 hashes of every declared `lawFile` against the frozen `.laws.json` manifest and, when `--expected-laws-sha256` is supplied, verifies the `.laws.json` manifest digest itself (`ANCHORED` vs `UNANCHORED`).
2. **`ownership` (`CLEAN` | `VIOLATION`):** Anchors comparisons to `baseCommit` (from `init-laws`), verifies history continuity (`git merge-base --is-ancestor <baseCommit> HEAD`), and checks both `git status --porcelain -uall` and `git diff --name-status --no-renames <baseCommit>` (excluding `.proofstack/**` and intact frozen `lawFiles`). This catches committed, staged, renamed, and untracked edits outside `ownedFiles`. *(Known limitation: `.gitignore`d paths do not appear in `git status` and remain outside this shield.)*
3. **`antiCheat` (`CLEAN` | `VIOLATION`):** Scans added lines in tracked unified diffs against `baseCommit` (`git diff <baseCommit> --unified=0`) and full contents of newly created untracked `ownedFiles` against built-in language profiles (`generic`, `typescript`, `javascript`, `python`, `rust`, `go`, `java`) plus optional custom rules and `maxDiffLines` budgets. Supports `"line"` scanning across all engines and optional `"code-aware"` lexical projection in the Node.js and Rust engines to exclude string literals and comments from false positives.
4. **`commands` (`PASS` | `FAIL` | `SKIPPED`):** Runs configured typecheck, lint, test, and build commands when Shields 1–3 pass (unless `--run-commands-always` is passed), recording exit codes, timings, and output tails.

### Receipt Freshness (`workspaceFingerprint`)

To guarantee that no post-verification edits or commits occurred before auditing, `verify` computes a deterministic SHA-256 `workspaceFingerprint` over:
- The raw-byte SHA-256 of `.laws.json`,
- The current `HEAD` commit hash (in `baseCommit` mode), and
- The lexicographically sorted list of changed non-`.proofstack/` files paired with each file's current SHA-256 (or `DELETED`).

`check-receipt` recomputes this fingerprint against the live workspace, rejects `baselineMode` downgrades or `baseCommit` history rewrites, validates `--expected-laws-sha256` when provided, and rejects stale or tampered state (`STALE_OR_INVALID`, exit code `1`).

---

## 4. Multi-Engine Boundary & Conformance

Protocol v1 ([protocol-v1.md](../src/skills/proofstack/references/protocol-v1.md)) decouples the markdown skill workflow from the gate executable:

- **Default Drop-In Engine:** `src/skills/proofstack/scripts/gate.mjs` targets **Node.js 18+** with zero external dependencies and JSDoc type checking (`// @ts-check`).
- **Native TypeScript Engine:** `engines/ts/gate.ts` provides a zero-dependency TypeScript implementation using strictly erasable syntax (Node.js 22.6+, Bun, Deno), backed by cross-engine parity tests (`engines/ts/gate.test.ts`).
- **Compiled Rust CLI Engine:** `engines/rust/` implements `proofstack-gate` with empty `[dependencies]` (`std`-only SHA-256, JSON, regex, and multi-language lexer modules), validated via `cargo test` and CI conformance runs.
- **Conformance Verification:** `engines/conformance/run-conformance.mjs` runs black-box CLI tests against any engine configured via `PROOFSTACK_ENGINE_CMD`, ensuring identical exit codes, JSON schemas, anti-cheat detection, and `workspaceFingerprint` hashes across Node.js, TypeScript, and Rust engines.

---

## 5. Repository Layout & Installation Model

- `src/` is the neutral source ([ADR 001](decisiones/001-harness-specific-bundles.md)): `src/skills/` (agentskills.io layout), `src/roles/*.md` (role prompts whose frontmatter declares `access` and `tier`, not tools or models), `src/roles.json` (role catalog), `src/presets.json` (model presets per tier), and `src/manifests/` (per-harness manifest templates). The repository root is not an installable plugin.
- `build/build.mjs bundle --target claude|antigravity|agents` generates one self-contained bundle per harness in `dist/` (git-ignored): `claude` carries `.claude-plugin/plugin.json` and agents with Claude Code tool names; `antigravity` carries `plugin.json` and agents with `read_file`/`write_file`/`edit_file`/`run_command`; `agents` carries `.agents/skills/` and `.agents/roles.json`. Tools come from one `access` table: `read-only` (no command execution), `read-only-exec`, `owned-write`, `law-write`.
- Every bundle ships its resolved role table (tier, model, effort, budget) as `roles.json` (`.agents/roles.json` in the `agents` bundle). At the start of a run, `scripts/doctor.mjs --roles` resolves each role's model in layers: `--models` from the invocation, then the project's `.bibman/models.json`, then the bundle. It prints the table, warns about Claude Code environment overrides, and writes `.bibman/models.resolved.json`, which `/telemetry` takes as the declared models ([ADR 005](decisiones/005-portable-guard-role-models-and-token-controls.md)). Effort is set when the bundle is built: as `effort` in Claude Code agent files, and not at all on Antigravity, which has no such field. The same goes for `maxTurns`, derived from each role's step budget, and `omitClaudeMd` for the read-only roles.
- `skills/orchestrator/scripts/repo-map.mjs` writes `.bibman/repo-map.md` before exploration when the coordinator cannot name where a slice lives: tracked files with the exported symbols of source files, within a size budget. Those explorers start from it instead of listing folders.
- The run guard is one pure core (`src/hooks/guard-core.mjs`), a run-state reader (`guard-state.mjs`) and one adapter per harness. The Claude Code adapter (`src/hooks/claude-hook.mjs`) ships in the Claude Code bundle as `hooks/hooks.json` -> `scripts/bibman-hook.mjs`, and the Antigravity adapter (`src/hooks/antigravity-hook.mjs`) ships in the Antigravity bundle as `hooks.json` -> `scripts/bibman-hook.mjs`, each alongside both shared modules. During a run both bundles allow only the roles the preflight declared, set each launch's model from `.bibman/models.resolved.json`, and block coordinator edits outside `.bibman/` and coordinator `git`/`gh`; Claude Code also keeps `implementer` edits inside the Owned Files of the run's briefs and `worker-lite` edits inside the run's `.proofstack/*.laws.json` manifests ([ADR 005](decisiones/005-portable-guard-role-models-and-token-controls.md)).
- `build/build.mjs install` copies the skills into a project instead: `claude` (`.claude/`), portable `open-skills` (`.agents/skills/` with `.agents/roles.json`), or `dual`. It also accepts `antigravity`, which writes the same plugin as `bundle`. Each layout has its own writer in `build.mjs`, listed in one `LAYOUTS` table. Both commands stop before writing when a script path in the rendered skills or agents does not exist in the layout. The `rust` engine is for project layouts only, since bundles do not ship its binary.
- Ephemeral task manifests and proof receipts live under `.proofstack/` and are excluded from version control via `.gitignore`.
- `engines/` houses shared conformance tests and alternative gate engine implementations without bloating skill or plugin installations.

---

## 6. CI & Release Workflows

Automation under `.github/workflows/` minimizes runner consumption while keeping all three engines verified:

- **`ci.yml`:** Triggers on `pull_request` targeting `develop` or `main` and on `push` to `main` (it does not re-run on merges into `develop`).
  - `conformance-node-ts` runs on `ubuntu-latest` (1x minute cost) executing Node.js 18+ conformance, TypeScript parity tests, TypeScript conformance, multi-provider installer tests (`build/build.test.mjs`), model & token telemetry tests (`tests/telemetry.test.mjs`), security audit pre-scanner & bridge tests (`tests/security-audit.test.mjs`), orchestrator skill contract tests (`tests/orchestrator-skill.test.mjs`), ship script tests (`tests/ship.test.mjs`, with temporary git repositories), guard hook tests (`tests/hook.test.mjs`), and Homebrew formula renderer tests (`packaging/homebrew/render-formula.test.mjs`).
  - `conformance-rust` runs on `ubuntu-latest` only when files under `engines/rust/`, `engines/conformance/`, or `.github/workflows/ci.yml` change (or on `push` to `main`).
- **`rust-release.yml`:** Triggers only on manual `workflow_dispatch` or `v*` tag pushes. It builds and verifies release binaries across `ubuntu-latest`, `windows-latest`, and `macos-arm64`, packages one zip per harness with `build.mjs bundle` (`bibman-orchestrator-claude-<version>.zip`, `-antigravity-<version>.zip`, `-agents-<version>.zip`; the job fails if the tag does not match the manifest version), generates per-artifact `.sha256` checksums plus consolidated `SHA256SUMS.txt`, issues free Sigstore/SLSA build provenance attestations (`actions/attest-build-provenance@v2`), and publishes tag releases without compiling release binaries locally. The harness bundles do not wait for a binary that never got a runner: the release goes out with a note, and re-running the failed jobs adds the binary and removes the note. A build that starts and fails still stops the release (`packaging/release/pending-binaries.mjs`).
