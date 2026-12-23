# Roadmap

Planned capabilities and engine implementations for the skills pack.

---

## Available Now

- **`/orchestrator`:** Multi-phase parallel wave orchestration with strict file ownership, worktree isolation, approval gates, and independent `verifier` / `reviewer` checks.
- **`/proofstack`:** Formal-first delegation skill with `feature`, `bugfix`, `refactor`, and `arena` playbooks, Protocol v1 specification, and Law-Guided Waves composition.
- **`/security-audit` (`src/skills/security-audit/scripts/audit-scan.mjs`, `facts.mjs`):** Read-only adversarial security and privacy audit skill defaulting to `--mode facts` (single-step `preflight` + 0-token static extractors for symlink ops, parity divergences, unguarded dictionary lookups, command execution, and input entry points + closed `bundle` adjudication + mechanical `validate-verdicts` with optional `bundleSha256` caching) and supporting opt-in `--mode deep` scout/auditor exploration, enforcing the 4-Proof Disproof Gate with an optional approval-gated bridge to `/proofstack` `bugfix` playbooks and Law-Guided Waves.
- **`/telemetry` (`src/skills/telemetry/scripts/telemetry.mjs`):** Zero-dependency multi-harness model visibility (`declared` vs. `observed` across Antigravity, Claude Code, Codex CLI, and Gemini CLI) and token consumption analyzer (progressive-disclosure offline overhead `L0`–`L4` vs. real transcript counters with automatic `<HOME>/...` path redaction).
- **Node.js 18+ Gate Engine (`gate.mjs`):** Zero-dependency deterministic verifier supporting `init-laws`, `verify`, `check-receipt`, and `profiles` with 7 built-in anti-cheat profiles and `--scan-mode code-aware` multi-language lexical projection.
- **Native TypeScript Gate Engine (`engines/ts/`):** Zero-dependency TypeScript implementation of Protocol v1 targeting Node 22.6+, Bun, and Deno with full `--scan-mode code-aware` parity, verified against `engines/conformance/` and cross-engine parity tests.
- **Compiled Rust CLI Gate Engine (`engines/rust/`):** Zero-dependency `proofstack-gate` binary (`std`-only) with `--scan-mode code-aware` lexical anti-cheat filtering, validated via `cargo test` and GitHub Actions CI/release workflows.
- **Shared Conformance Suite (`engines/conformance/`):** Black-box Protocol v1 test suite for cross-engine parity.
- **Neutral Source & Harness Bundles (`src/`, `build/build.mjs bundle`, [ADR 001](decisiones/001-harness-specific-bundles.md) complete):** One release zip per harness (`claude`, `antigravity`, `agents`), each with a harness marker and `scripts/doctor.mjs`, plus per-role models through `bibman.config.json`. Skills and neutral role definitions in `src/`, built into `dist/claude`, `dist/antigravity`, and `dist/agents`, each with only its own manifest and tool names ([ADR 001](decisiones/001-harness-specific-bundles.md), increment 1).
- **Multi-Provider Presets & Portable Installer (`build/`):** Zero-dependency packaging CLI supporting `claude`, `open-skills` (`.agents/skills/` + `.agents/roles.json`), `dual`, and standalone `antigravity` plugin bundles across model-tier presets (`default`, `antigravity`, `openai`, `local-oss`, etc.) and selectable gate engines (`node`, `ts`, `rust`).
- **Release Provenance, Plugin Bundle & Homebrew Packaging (`packaging/homebrew/`, `.github/workflows/rust-release.yml`):** GitHub Artifact Attestations (Sigstore/SLSA), consolidated `SHA256SUMS.txt`, automated `bibman-orchestrator-antigravity-plugin.zip` release bundle, and source-build Homebrew formula.
- **Subagent Role Definitions (`src/roles/`):** Specialized definitions for `explorer`, `implementer`, `reviewer`, `verifier`, `lawgiver`, `worker-lite`, `formal-auditor`, `security-scout`, and `security-auditor`.

---

## Planned

1. **Verify `npx skills add` with the `src/skills/` layout:** done (2026-12-14). `npx --yes skills add . --list` validated `skills.sh.json` (`./src/skills`) and discovered all 4 skills (`orchestrator`, `proofstack`, `security-audit`, `telemetry`).
2. **Cost-weighted budgets and explicit plan approval ([ADR 002](decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md)):**
   - done (increment 1): `/telemetry` reports new tokens and an estimated cost per run, with the budget schema v2;
   - done (increment 2): `/orchestrator` stops after the plan unless the run is explicitly pre-approved, and coordinators save steps;
   - done (increment 3): default budgets are calibrated from measured runs ([budgets](budgets.md)); most limits are preliminary until more runs exist;
   - recalibrate with more runs, including two implementers in one wave and the proofstack roles, and add cost limits once runs on the declared models exist.
3. **Coordinator scope, no silent fallback and consumption attribution ([ADR 003](decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md)):**
   - done (increment 1): `/telemetry` shows steps and new tokens per activity, flags `general-purpose` runs and coordinator edits, lists zero-token engine calls, and reports review verdicts, fix rounds and the first `gate.mjs verify` attempt;
   - done (increment 2): a `doctor.mjs --roles` preflight before planning in the three workflow skills, a role that fails to launch stops the run with the error and the fix instead of falling back to `general-purpose`, the coordinator only plans, instructs, decides from acceptance commands and the reviewer's verdict, and runs the zero-token scripts plus one check per wave, subagent reports are capped at about 40 lines, and every fix goes through a fix brief;
   - first-pass results of acceptance commands: `/telemetry` cannot yet link a command to the plan's criterion;
   - done (increment 3): a zero-token ship script (`ship.mjs`) for commits, pushes, PRs and worktree merges, with fixed refusals, used by the `/orchestrator` coordinator instead of typing git commands;
   - done (increment 4): a Claude Code `PreToolUse` hook in the Claude bundle that, during an orchestration run (from the doctor preflight to `doctor.mjs --end-run`), blocks undeclared agent types, coordinator edits outside `.bibman/`, and `git` or `gh` typed by the coordinator; the hook input's `agent_id` tells subagents apart, so they are never blocked;
   - done (increment 5): the implementer scenario was re-measured with each build ([budgets](budgets.md#re-measure-after-adr-003)). The coordinator now does only its own work. On a one-file task that costs slightly more, about $0.72 against $0.66 estimated, so the coordinator limits stay until a multi-wave run is measured under the new rules;
   - measure a multi-wave run (several implementers, a fix round, a commit) under ADR 003 and recalibrate the coordinator budget from it.
4. **Release testing on every harness ([release testing](release-testing.md)):**
   - done: harness notes per bundle, so the shared skill text is harness-neutral;
   - done: the release test matrix (automated checks, live scenarios per harness, how results are recorded);
   - done: live Antigravity pass of the matrix (`H1`, `O1`, `O3`, `O4`, `O6` dry-run, `N1`, `N2`, `N3`, `M1`, `G1`, `S1`, `P1`, `T1`);
   - done: README update and stable `v0.3.0` release.
   - done: `v0.3.1`, with every scenario of the matrix run on Claude Code and Antigravity.
5. **ADR 004 (to write): evaluation and durable runs.** Not decided yet:
   - an evaluation suite of tasks with expected results, so a skill change can be judged better or worse (Claude Code's `claude plugin eval` is a candidate);
   - a side-by-side run of the same task on two models to measure the quality cost of cheaper agents;
   - a run state file (plan, contracts, wave status, verdicts) so a run can resume in a new session between waves, with a small context.
6. **Portable workflow guard, role model assignment and token controls ([ADR 005](decisiones/005-portable-guard-role-models-and-token-controls.md)):**
   - probes: done in Claude Code and Antigravity (H1 confirmed root `hooks.json`, `deny`, `overwrite` on `Model`, `PLUGIN_DATA` and `rootConversationId` to tell coordinator and subagents apart);
   - done: each role's model resolved in layers (`--models`, the project's `.bibman/models.json`, the bundle), shown by the doctor and in the approval gate, with environment warnings and `/telemetry` reading the run's table; effort per role set at build time (recalibrated in increment 5);
   - done in Claude Code and Antigravity: one guard core with an adapter per harness. Both bundles allow only the roles the preflight declared, set each launch's model from the doctor's table, and block coordinator edits outside `.bibman/` and coordinator `git`/`gh`; Claude Code also keeps `implementer` and `worker-lite` edits inside their owned files;
   - done: `maxTurns` derived from the budgets (one turn is one step, measured), project instructions skipped for `explorer`, `verifier` and `security-scout`, and the zero-token repo map `repo-map.mjs`;
   - done (increment 5): the Antigravity calibration runs and the Claude Code re-measure of the read-only roles are in [budgets](budgets.md). `explorer` keeps `effort: low`, `verifier` runs at the session's effort, `security-scout` at `high`, and the repo map is written only when a slice cannot be located.
   - done: a failed `verify` command says which checks failed, in the three gate engines, so `worker-lite` does not retry blindly.
7. **Harden `build.mjs`:**
   - check that no `gate.mjs` or script path is left unrewritten after copying skills;
   - fail clearly when `--engine rust` is used for a bundle that does not ship the `proofstack-gate` binary;
   - remove the legacy `rewriteAgentFrontmatterModel` and `rewriteAgentFrontmatterForAntigravity` exports and the duplicate tool maps;
   - split `runInstall` by layout so a new harness does not touch one 250-line function;
   - present `bundle` and the release zips, not `install`, as the main path in the docs.
8. **Homebrew Tap Publishing & Optional Windows Authenticode CA:**
   - Publish `packaging/homebrew/proofstack-gate.rb` with tagged tarball checksums and evaluate an Authenticode signing certificate (such as Certum Open Source or Foundation sponsorship) once project adoption grows.
