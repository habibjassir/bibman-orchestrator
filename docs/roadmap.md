# Roadmap

Planned capabilities and engine implementations for the skills pack.

---

## Available Now

- **`/orchestrator`:** Multi-phase parallel wave orchestration with strict file ownership, worktree isolation, approval gates, and independent `verifier` / `reviewer` checks.
- **`/proofstack`:** Formal-first delegation skill with `feature`, `bugfix`, `refactor`, and `arena` playbooks, Protocol v1 specification, and Law-Guided Waves composition.
- **`/security-audit` (`skills/security-audit/scripts/audit-scan.mjs`):** Read-only adversarial security and privacy audit skill combining a 0-token static pre-scanner (secrets/privacy with masked excerpts, GitHub Actions workflow hazards, and dangerous code sinks across full repos or `--diff <ref>`), asymmetric read-only `security-scout` and `security-auditor` roles enforcing the 4-Proof Disproof Gate, and an optional approval-gated bridge to `/proofstack` `bugfix` playbooks and Law-Guided Waves.
- **`/telemetry` (`skills/telemetry/scripts/telemetry.mjs`):** Zero-dependency multi-harness model visibility (`declared` vs. `observed` across Antigravity, Claude Code, Codex CLI, and Gemini CLI) and token consumption analyzer (progressive-disclosure offline overhead `L0`–`L4` vs. real transcript counters with automatic `<HOME>/...` path redaction).
- **Node.js 18+ Gate Engine (`gate.mjs`):** Zero-dependency deterministic verifier supporting `init-laws`, `verify`, `check-receipt`, and `profiles` with 7 built-in anti-cheat profiles and `--scan-mode code-aware` multi-language lexical projection.
- **Native TypeScript Gate Engine (`engines/ts/`):** Zero-dependency TypeScript implementation of Protocol v1 targeting Node 22.6+, Bun, and Deno, verified against `engines/conformance/` and cross-engine parity tests.
- **Compiled Rust CLI Gate Engine (`engines/rust/`):** Zero-dependency `proofstack-gate` binary (`std`-only) with `--scan-mode code-aware` lexical anti-cheat filtering, validated via `cargo test` and GitHub Actions CI/release workflows.
- **Shared Conformance Suite (`engines/conformance/`):** Black-box Protocol v1 test suite for cross-engine parity.
- **Universal Root Layout & Native Manifests (`skills/`, `agents/`, `plugin.json`, `.claude-plugin/plugin.json`):** Open `agentskills.io` root structure (`npx skills add` compatible) with native Antigravity and Claude Code plugin manifests and rewritten relative gate references.
- **Multi-Provider Presets & Portable Installer (`adapters/`):** Zero-dependency packaging CLI supporting `claude`, `open-skills` (`.agents/skills/` + `.agents/roles.json`), `dual`, and standalone `antigravity` plugin bundles across model-tier presets (`default`, `antigravity`, `openai`, `local-oss`, etc.) and selectable gate engines (`node`, `ts`, `rust`).
- **Release Provenance, Plugin Bundle & Homebrew Packaging (`packaging/homebrew/`, `.github/workflows/rust-release.yml`):** GitHub Artifact Attestations (Sigstore/SLSA), consolidated `SHA256SUMS.txt`, automated `bibman-orchestrator-antigravity-plugin.zip` release bundle, and source-build Homebrew formula.
- **Subagent Role Definitions (`agents/`):** Specialized definitions for `explorer`, `implementer`, `reviewer`, `verifier`, `lawgiver`, `worker-lite`, `formal-auditor`, `security-scout`, and `security-auditor`.

---

## Planned

1. **Homebrew Tap Publishing & Optional Windows Authenticode CA:**
   - Publish `packaging/homebrew/proofstack-gate.rb` with tagged tarball checksums and evaluate an Authenticode signing certificate (such as Certum Open Source or Foundation sponsorship) once project adoption grows.
2. **Code-Aware Lexical Parity in TypeScript Engine:**
   - Port the multi-language lexical projection (`--scan-mode code-aware`) to `engines/ts/gate.ts` (already supported in `engines/rust/` and `gate.mjs`) to complete full three-engine parity.
