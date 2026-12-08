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
- **Release Provenance, SignPath Hook & Homebrew Packaging (`packaging/homebrew/`, `.github/workflows/rust-release.yml`):** Sigstore/SLSA build attestations, consolidated `SHA256SUMS.txt`, gated SignPath Foundation Windows EV signing, and source-build Homebrew formula.
- **Subagent Adapters (`.claude/agents/`):** Specialized definitions for `explorer`, `implementer`, `reviewer`, `verifier`, `lawgiver`, `worker-lite`, and `formal-auditor`.

---

## Planned

1. **SignPath Foundation Enrollment & Homebrew Tap Publishing:**
   - Complete SignPath Foundation project registration for live Windows EV signing and publish `packaging/homebrew/proofstack-gate.rb` with tagged tarball checksums.
2. **Code-Aware Lexical Parity in Node.js & TypeScript Engines:**
   - Port the multi-language lexical projection (`--scan-mode code-aware`) to `gate.mjs` and `engines/ts/gate.ts`.
