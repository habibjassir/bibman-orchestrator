# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- **Proofstack skill (`.claude/skills/proofstack/`):** Formal-first delegation workflow separating immutable specifications (`LAWS`) from bounded implementation (`PROOF`) and read-only auditing.
- **Playbooks:** Structured workflows for `feature`, `bugfix`, `refactor`, and `arena` tasks.
- **Protocol v1 specification:** Standardized CLI subcommands (`init-laws`, `verify`, `check-receipt`, `profiles`), `.laws.json` / `.proof.json` schemas, exit codes, and deterministic `workspaceFingerprint` algorithm.
- **Node.js 18+ deterministic gate engine (`gate.mjs`):** Zero-dependency verification script enforcing SHA-256 law immutability, strict `ownedFiles` boundaries via `git status`, anti-cheat scanning across 7 built-in profiles (`generic`, `typescript`, `javascript`, `python`, `rust`, `go`, `java`), diff-line budgets, and command execution receipts.
- **Shared conformance suite (`engines/conformance/`):** Black-box Protocol v1 test suite reusable across alternative gate engine implementations.
- **Subagent adapters (`.claude/agents/`):** Added `lawgiver`, `worker-lite`, and `formal-auditor` definitions.
- **Technical documentation:** Added `docs/architecture.md` and `docs/roadmap.md`, and ignored ephemeral `.proofstack/` artifacts in `.gitignore`.

### Changed
- **Orchestrator composition:** Added an optional Law-Guided Waves integration hook to `.claude/skills/orchestrator/SKILL.md`.
- **README:** Updated installation, layout, gate engine, and documentation sections.
