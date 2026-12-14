<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="assets/logo-light.png" />
  <img src="assets/logo-light.png" alt="Bibman Orchestrator octopus logo" width="128" height="128" />
</picture>

<br />

<img src="assets/BibmanOrchestratorBanner.jpg" alt="Bibman Orchestrator" width="680" />

<h4>Formal-first orchestration and zero-token verification gates.</h4>

<p>
  Coordinate dependency-ordered parallel waves (<code>/orchestrator</code>) and enforce immutable <code>LAWS</code>/<code>PROOF</code> contracts locally (<code>/proofstack</code>).
</p>

[![CI](https://img.shields.io/github/actions/workflow/status/habibjassir/bibman-orchestrator/ci.yml?branch=main&style=flat&logo=githubactions&logoColor=white&label=CI&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&label=release&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases/latest)
[![GitHub downloads](https://img.shields.io/github/downloads/habibjassir/bibman-orchestrator/total?style=flat&logo=github&logoColor=white&label=downloads&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases)
[![GitHub stars](https://img.shields.io/github/stars/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/stargazers)
[![Engines: Node · TS · Rust](https://img.shields.io/badge/engines-Node%20%C2%B7%20TS%20%C2%B7%20Rust-4214BD?style=flat&logo=rust&logoColor=white)](docs/engines-and-testing.md)
[![Provenance: Sigstore SLSA](https://img.shields.io/badge/provenance-Sigstore%20SLSA-4214BD?style=flat&logo=sigstore&logoColor=white)](docs/signing-and-verification.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-161616?style=flat)](LICENSE)
[![Idioma: Español](https://img.shields.io/badge/idioma-Espa%C3%B1ol-4214BD?style=flat)](README.es.md)

<br />

[**Quick Start**](#quick-start) &nbsp;&bull;&nbsp; [Starter Prompts](docs/starter-prompts.md) &nbsp;&bull;&nbsp; [Workflows](docs/workflows.md) &nbsp;&bull;&nbsp; [Installation](docs/installation.md) &nbsp;&bull;&nbsp; [Engines & Tests](docs/engines-and-testing.md) &nbsp;&bull;&nbsp; [Releases](https://github.com/habibjassir/bibman-orchestrator/releases) &nbsp;&bull;&nbsp; [Contributing](CONTRIBUTING.md)

</div>

---

## What It Does

Bibman Orchestrator is a harness-agnostic skills and verification pack (neutral source in `src/`, built into one bundle per harness by `build/build.mjs`) that runs **100% locally** with zero external runtime dependencies.

| Skill | Purpose | Core Flow | Roles |
| :--- | :--- | :--- | :--- |
| **`/orchestrator`** | Multi-file wave orchestration | Parallel explore → plan + approval gate → disjoint waves → verify & review | `explorer`, `implementer`, `reviewer`, `verifier` |
| **`/proofstack`** | Immutable `LAWS` & zero-token gates | SHA-256 law freeze → bounded edits (`max 3` gate retries) → `check-receipt` audit | `lawgiver`, `worker-lite`, `formal-auditor` |
| **`/security-audit`** | Read-only adversarial security audit | 0-token pre-scan → parallel scouts → 4-proof disproof gate → optional `bugfix` bridge | `security-scout`, `security-auditor` |
| **`/telemetry`** | Model visibility & token telemetry | Declared vs. observed transcript models + progressive offline overhead (`L0`–`L4`) vs. real tokens | Zero-token CLI (`telemetry.mjs`) |

Both skills compose cleanly via **Law-Guided Waves** (`lawgiver` freezes wave contracts while `worker-lite` iterates locally against the deterministic gate). See [docs/workflows.md](docs/workflows.md) for diagrams, playbooks, and role definitions.

---

## Quick Start

Install into any `agentskills.io`-compatible harness:

```bash
npx skills add habibjassir/bibman-orchestrator
```

### Available Releases

| Channel | Version | Status | Release Notes | Downloads |
| :--- | :--- | :--- | :--- | :--- |
| **Stable (Recommended)** | `v0.2.0` | Verified & tested | [v0.2.0](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.2.0) | [Antigravity `.zip`](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.2.0/bibman-orchestrator-antigravity-plugin.zip) |
| **Preview / Pre-release** | `v0.3.0-rc.3` | Release candidate | [v0.3.0-rc.3](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.3.0-rc.3) | [Claude Code](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-claude-0.3.0-rc.3.zip) · [Antigravity](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-antigravity-0.3.0-rc.3.zip) · [Other harnesses](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.3/bibman-orchestrator-agents-0.3.0-rc.3.zip) |

Starting with `v0.3.0-rc.2`, each release publishes one zip per harness. Download only the one for your harness:

| Harness | Asset | Install |
| :--- | :--- | :--- |
| Claude Code | `bibman-orchestrator-claude-<version>.zip` | Upload it in the Claude desktop app's plugin screen, or extract it and run `/plugin marketplace add <folder>` then `/plugin install bibman-orchestrator@bibman` |
| Antigravity | `bibman-orchestrator-antigravity-<version>.zip` | Extract it into its own folder inside `~/.gemini/config/plugins/` |
| Any other harness | `bibman-orchestrator-agents-<version>.zip` | Extract it at your project root (creates `.agents/`) |

`v0.2.0` only includes the Antigravity zip; do not load it in Claude Code. Each bundle ships `scripts/doctor.mjs`, which reports when a bundle runs under the wrong harness.

> **Note:** GitHub `releases/latest` remains pinned to the verified **Stable** release while hyphenated tags (`v0.3.0-rc.3`) are published as Pre-releases. Note that `npx skills add` installs the latest commit on `main`.

- **Antigravity (drop-in, no terminal):** Download the `.zip` from the channel you want above (or browse [GitHub Releases](https://github.com/habibjassir/bibman-orchestrator/releases)) and extract it inside `~/.gemini/config/plugins/` (so `plugin.json` sits one level inside `plugins/<folder>/plugin.json`).
- **More providers & custom tiers:** See [docs/installation.md](docs/installation.md) for Claude Code, `--target antigravity|claude|open-skills|dual`, presets, and engine selection (`node`, `ts`, `rust`).

---

## Usage

```text
/proofstack bugfix Fix race condition in token refresh without changing public types
```

```text
/orchestrator Implement multi-tenant rate limiting using Proofstack Law-Guided Waves
```

```text
/security-audit --diff develop
```

```text
/telemetry report
```

For full requests by project type (a website design, a feature across modules, a bug fix, a refactor, a security review) and how to choose models for one run, see [docs/starter-prompts.md](docs/starter-prompts.md).

---

## Guides & Reference

| Topic | Document |
| :--- | :--- |
| Starter prompts by project type | [docs/starter-prompts.md](docs/starter-prompts.md) |
| Workflows, diagrams, playbooks & subagent roles | [docs/workflows.md](docs/workflows.md) |
| Provider setup & portable installer (`build/build.mjs`) | [docs/installation.md](docs/installation.md) |
| Gate engines (`Node`, `TS`, `Rust`), repo tree & test commands | [docs/engines-and-testing.md](docs/engines-and-testing.md) |
| Architecture & deterministic shield internals | [docs/architecture.md](docs/architecture.md) |
| Release checksums, Sigstore provenance & verification | [docs/signing-and-verification.md](docs/signing-and-verification.md) |
| Local-only guarantees & network disclosure | [docs/privacy-policy.md](docs/privacy-policy.md) |
| Contributing workflow, conventions & bug reports | [CONTRIBUTING.md](CONTRIBUTING.md) |
| Roadmap & release history | [docs/roadmap.md](docs/roadmap.md) · [CHANGELOG.md](CHANGELOG.md) |

---

## License

Released under the [MIT License](LICENSE).
