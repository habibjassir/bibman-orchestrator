# Roadmap

Planned capabilities and engine implementations for the skills pack.

---

## Available Now

- **`/orchestrator`:** Multi-phase parallel wave orchestration with strict file ownership, worktree isolation, approval gates, and independent `verifier` / `reviewer` checks.
- **`/proofstack`:** Formal-first delegation skill with `feature`, `bugfix`, `refactor`, and `arena` playbooks, Protocol v1 specification, and Law-Guided Waves composition.
- **Node.js 18+ Gate Engine (`gate.mjs`):** Zero-dependency deterministic verifier supporting `init-laws`, `verify`, `check-receipt`, and `profiles` with 7 built-in anti-cheat profiles.
- **Native TypeScript Gate Engine (`engines/ts/`):** Zero-dependency TypeScript implementation of Protocol v1 targeting Node 22.6+, Bun, and Deno, verified against `engines/conformance/` and cross-engine parity tests.
- **Compiled Rust CLI Gate Engine (`engines/rust/`):** Zero-dependency `proofstack-gate` binary (`std`-only) validated via `cargo test` and GitHub Actions CI/release workflows.
- **Shared Conformance Suite (`engines/conformance/`):** Black-box Protocol v1 test suite for cross-engine parity.
- **Subagent Adapters (`.claude/agents/`):** Specialized definitions for `explorer`, `implementer`, `reviewer`, `verifier`, `lawgiver`, `worker-lite`, and `formal-auditor`.

---

## Planned

1. **Additional Runner & Model-Tier Adapters:**
   - Dedicated installation presets and `.agents/skills/` packaging helpers for multi-provider environments.
