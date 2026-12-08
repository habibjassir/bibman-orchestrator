# Roadmap

Planned capabilities and engine implementations for the skills pack.

---

## Available Now

- **`/orchestrator`:** Multi-phase parallel wave orchestration with strict file ownership, worktree isolation, approval gates, and independent `verifier` / `reviewer` checks.
- **`/proofstack`:** Formal-first delegation skill with `feature`, `bugfix`, `refactor`, and `arena` playbooks, Protocol v1 specification, and Law-Guided Waves composition.
- **Node.js 18+ Gate Engine (`gate.mjs`):** Zero-dependency deterministic verifier supporting `init-laws`, `verify`, `check-receipt`, and `profiles` with 7 built-in anti-cheat profiles.
- **Native TypeScript Gate Engine (`engines/ts/`):** Zero-dependency TypeScript implementation of Protocol v1 targeting Node 22.6+, Bun, and Deno, verified against `engines/conformance/` and cross-engine parity tests.
- **Compiled Rust CLI Gate Engine (`engines/rust/`):** Zero-dependency `proofstack-gate` binary (`std`-only) with `--scan-mode code-aware` lexical anti-cheat filtering, validated via `cargo test` and GitHub Actions CI/release workflows.
- **Shared Conformance Suite (`engines/conformance/`):** Black-box Protocol v1 test suite for cross-engine parity.
- **Multi-Provider Presets & Portable Installer (`adapters/`):** Zero-dependency packaging CLI supporting `.claude/`, `.agents/skills/` (`.agents/roles.json`), and dual layouts across model-tier presets and selectable gate engines.
- **Subagent Adapters (`.claude/agents/`):** Specialized definitions for `explorer`, `implementer`, `reviewer`, `verifier`, `lawgiver`, `worker-lite`, and `formal-auditor`.

---

## Planned

1. **Open-Source Provenance & Signing (`v0.1.x`):**
   - **GitHub Artifact Attestations (`Sigstore` / `SLSA`):** Free cryptographic build-provenance attestations for Linux, Windows, and macOS release artifacts.
   - **Windows Authenticode (`SignPath Foundation`):** Free open-source EV code signing via GitHub Actions.
   - **macOS Package Distribution (`Homebrew`):** Tap/formula distribution alongside `cargo install` for friction-free CLI installation.
