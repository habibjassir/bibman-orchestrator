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
  Combine dependency-ordered parallel waves (<code>/orchestrator</code>) with immutable <code>LAWS</code>/<code>PROOF</code> specifications and local deterministic verification (<code>/proofstack</code>).
</p>

[![CI](https://img.shields.io/github/actions/workflow/status/habibjassir/bibman-orchestrator/ci.yml?branch=main&style=flat&logo=githubactions&logoColor=white&label=CI&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/actions/workflows/ci.yml)
[![GitHub release](https://img.shields.io/github/v/release/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&label=release&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases/latest)
[![GitHub downloads](https://img.shields.io/github/downloads/habibjassir/bibman-orchestrator/total?style=flat&logo=github&logoColor=white&label=downloads&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/releases)
[![GitHub stars](https://img.shields.io/github/stars/habibjassir/bibman-orchestrator?style=flat&logo=github&logoColor=white&color=009CFD)](https://github.com/habibjassir/bibman-orchestrator/stargazers)
[![Engines: Node · TS · Rust](https://img.shields.io/badge/engines-Node%20%C2%B7%20TS%20%C2%B7%20Rust-4214BD?style=flat&logo=rust&logoColor=white)](#gate-engine--conformance-tests)
[![Provenance: Sigstore SLSA](https://img.shields.io/badge/provenance-Sigstore%20SLSA-4214BD?style=flat&logo=sigstore&logoColor=white)](docs/signing-and-verification.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-161616?style=flat)](LICENSE)

<br />

[**Quick Start**](#installation) &nbsp;&bull;&nbsp; [Included Skills](#included-skills) &nbsp;&bull;&nbsp; [Releases](https://github.com/habibjassir/bibman-orchestrator/releases) &nbsp;&bull;&nbsp; [Verification](docs/signing-and-verification.md) &nbsp;&bull;&nbsp; [Architecture](docs/architecture.md) &nbsp;&bull;&nbsp; [Privacy](docs/privacy-policy.md)

</div>

---

## Included Skills

### 1. `/orchestrator` — Wave-Based Parallel Execution
Turns complex, multi-file engineering tasks into dependency-ordered waves with disjoint `Owned Files`, optional Git worktree isolation, a mandatory Phase 2 approval gate, and independent `verifier` + `reviewer` checks.

```text
Request ─▶ [Phase 1: Parallel Explore] ─▶ [Phase 2: Contracts & Waves + Approval Gate]
        ─▶ [Phase 3: Wave Execution]   ─▶ [Phase 4: Independent Verify & Review]
```

### 2. `/proofstack` — Immutable `LAWS`, Deterministic Gate & Formal Audit
Inspired by **Bend 2** (`LAWS`/`PROOF` immutability and low-inference specs) and **`pstack`** (task playbooks, anti-slop hygiene, and evidence-backed *"Prove It Works"* gates), `/proofstack` lets a High-Tier role lock specifications before delegating implementation to Low-Tier workers:

```text
[High-Tier: lawgiver]
   ├── Selects Playbook (`feature`, `bugfix`, `refactor`, `arena`)
   ├── Writes immutable `lawFiles` & freezes SHA-256 manifest (`gate.mjs init-laws`)
   └── Drafts Low-Inference Work Packet (disjoint `ownedFiles`)
          │
          ▼
[Low-Tier: worker-lite] (max 3 closed-loop cycles)
   └── Edits ONLY `ownedFiles` ─▶ [0-Token Gate: `gate.mjs verify`]
                                    ├── Shield 1: `lawsIntegrity` (SHA-256 unchanged)
                                    ├── Shield 2: `ownership` (`git status` strictly in `ownedFiles`)
                                    ├── Shield 3: `antiCheat` (no `@ts-ignore`, `as any`, `unsafe`, `.skip`, `TODO`, over-budget diff)
                                    └── Shield 4: `commands` (typecheck, lint, tests) ─▶ `.proof.json`
          │
          ▼
[High-Tier Read-Only: formal-auditor]
   ├── Runs `gate.mjs check-receipt` (cryptographic `workspaceFingerprint` freshness)
   └── Audits diff & laws for vacuous proofs, over-mocking, security, and slop ─▶ SEALED / REJECTED
```

Both skills compose cleanly: `/orchestrator` can activate **Law-Guided Waves** so `lawgiver` freezes wave contracts, `worker-lite` executes bounded waves under the deterministic gate, and `formal-auditor` verifies receipts in Phase 4.

---

## Directory Layout

```text
plugin.json                      # Antigravity native plugin manifest (logo + prompts)
.claude-plugin/plugin.json         # Claude Code native plugin manifest

skills/                          # Canonical Agent Skills source (agentskills.io layout)
├── orchestrator/
│   ├── SKILL.md
│   └── references/
│       ├── coordination-patterns.md
│       ├── delegation-templates.md
│       └── verification-checklist.md
└── proofstack/
    ├── SKILL.md                 # Harness-agnostic workflow (High-Tier / Low-Tier / Read-Only)
    ├── playbooks/
    │   ├── feature.md
    │   ├── bugfix.md
    │   ├── refactor.md
    │   └── arena.md
    ├── references/
    │   ├── protocol-v1.md           # CLI, JSON schemas, fingerprint & exit codes
    │   ├── bend-laws-guide.md       # Writing non-vacuous LAWS across languages
    │   ├── work-packet-templates.md # Verbatim specs, packets & reports
    │   └── harness-adapters.md      # Mapping tiers across runners & single-thread fallback
    └── scripts/
        └── gate.mjs             # Default Node.js 18+ gate engine (0 external deps)

agents/                          # Role definitions mapped to high/low/read-only tiers
├── explorer.md                  # Read-only codebase investigator
├── implementer.md               # Scoped Work Unit implementer
├── reviewer.md                  # Read-only diff & contract auditor
├── verifier.md                  # Read-only check & test runner
├── lawgiver.md                  # High-Tier formal spec & Low-Inference Work Packet author
├── worker-lite.md               # Low-Tier bounded worker under deterministic gate
└── formal-auditor.md            # High-Tier read-only receipt & anti-slop auditor

.github/
└── workflows/
    ├── ci.yml                   # PR & main conformance checks (path-filtered Rust job)
    └── rust-release.yml         # Cross-platform binaries + Antigravity plugin zip release

adapters/
├── README.md                    # Portable packaging & preset usage
├── presets.json                 # Multi-provider tier presets (default, antigravity, openai, local-oss, etc.)
├── install.mjs                  # Zero-dependency installer (claude, open-skills, dual, antigravity)
└── install.test.mjs             # Unit & CLI integration tests

assets/
├── BibmanOrchestratorBanner.jpg # Web-optimized README banner
├── Mr.Orchestrator-Bibman.png   # High-resolution octopus emblem source
├── logo-dark.png                # Soft-medallion octopus emblem for dark mode
└── logo-light.png               # Trimmed transparent octopus emblem for light mode

engines/
├── conformance/
│   ├── README.md
│   └── run-conformance.mjs      # Shared Protocol v1 black-box test suite
├── ts/
│   ├── README.md
│   ├── tsconfig.json
│   ├── gate.ts                  # Native TypeScript engine (Node 22.6+ / Bun / Deno)
│   └── gate.test.ts             # Unit & cross-engine parity tests
└── rust/
    ├── Cargo.toml               # Zero-dependency Rust CLI engine (`std` only)
    ├── README.md
    └── src/
        ├── main.rs              # CLI subcommands & in-process integration tests
        ├── protocol.rs          # Protocol v1 normalization, diffs, profiles & fingerprint
        ├── lexer.rs             # Multi-language lexer for code-aware anti-cheat scanning
        ├── json.rs              # RFC 8259 parser & pretty serializer
        ├── regex_lite.rs        # Built-in regex engine for anti-cheat profiles
        └── sha256.rs            # FIPS 180-4 SHA-256 implementation

packaging/
└── homebrew/
    ├── proofstack-gate.rb       # Homebrew formula building Rust CLI from source
    ├── render-formula.mjs       # Deterministic formula renderer
    └── render-formula.test.mjs  # Renderer unit & CLI tests
```

---

## Installation

### Universal (`npx skills`) — Any Compatible Harness

Because `skills/` sits at the repository root following the open `agentskills.io` standard, install into Claude Code, Cursor, Codex, Windsurf, Copilot, Gemini CLI, or `.agents/skills/` with a single command:

```bash
npx skills add habibjassir/bibman-orchestrator
```

### Antigravity (Drop-In Plugin, No Terminal Needed)

Download `bibman-orchestrator-antigravity-plugin.zip` from [GitHub Releases](https://github.com/habibjassir/bibman-orchestrator/releases) and extract it into `~/.gemini/config/plugins/bibman-orchestrator/`. It appears immediately under **Customizations → Installed** with the bundled Node.js `gate.mjs` engine ready to run.

### Claude Code (Plugin or Project Copy)

The repository includes `.claude-plugin/plugin.json` at the root, or copy/install project-scoped files into `.claude/` using the portable installer below:

```bash
node adapters/install.mjs install --dest /path/to/your-project --target claude --preset default
```

### Portable Multi-Provider Installer (`adapters/install.mjs`)

Package skills, `.gitignore` rules, model-tier presets (`default`, `antigravity`, `tiered-strict`, `openai`, `local-oss`, `open-weights`, `abstract`), rewritten gate commands, and engine selection (`node`, `ts`, `rust`):

```bash
node adapters/install.mjs list-presets --json
node adapters/install.mjs install --dest /path/to/your-project --target dual --preset openai --engine ts
node adapters/install.mjs install --dest ~/.gemini/config/plugins/bibman-orchestrator --target antigravity
```

See [adapters/README.md](adapters/README.md) and [skills/proofstack/references/harness-adapters.md](skills/proofstack/references/harness-adapters.md) for all flags and `.agents/roles.json` output.

---

## Gate Engine & Conformance Tests

The default gate engine (`skills/proofstack/scripts/gate.mjs`) requires **Node.js 18+** and **zero npm dependencies**. Built-in anti-cheat profiles cover `generic`, `typescript`, `javascript`, `python`, `rust`, `go`, and `java`.

Run the shared Protocol v1 conformance suite, TypeScript parity tests, and Rust tests:

```bash
node --test engines/conformance/run-conformance.mjs
node --test engines/ts/gate.test.ts
PROOFSTACK_ENGINE_CMD="node engines/ts/gate.ts" node --test engines/conformance/run-conformance.mjs
node --test adapters/install.test.mjs
node --test packaging/homebrew/render-formula.test.mjs
cargo test --manifest-path engines/rust/Cargo.toml
```

### Multi-Engine Support (Protocol v1)
- **Node.js 18+ (`gate.mjs`):** Included drop-in engine (`// @ts-check`, zero dependencies).
- **TypeScript (`engines/ts/gate.ts`):** Included native TypeScript engine (Node 22.6+ / Bun / Deno, zero dependencies) verified against `engines/conformance/`.
- **Rust (`engines/rust/`):** Included zero-dependency compiled CLI engine (`proofstack-gate`, `std`-only) with optional `--scan-mode code-aware` lexical anti-cheat analysis, verified by `cargo test` and GitHub Actions conformance builds (`.github/workflows/rust-release.yml`).

---

## Documentation

- Technical architecture & deterministic shields: [docs/architecture.md](docs/architecture.md)
- Release signing, attestations & verification: [docs/signing-and-verification.md](docs/signing-and-verification.md)
- Code signing policy: [docs/code-signing-policy.md](docs/code-signing-policy.md)
- Privacy policy: [docs/privacy-policy.md](docs/privacy-policy.md)
- Roadmap: [docs/roadmap.md](docs/roadmap.md)
- Changelog: [CHANGELOG.md](CHANGELOG.md)

---

## Usage

Invoke either skill explicitly or compose them on complex changes:

```text
/proofstack bugfix Fix race condition in token refresh without changing public types
```

```text
/orchestrator Implement multi-tenant rate limiting using Proofstack Law-Guided Waves
```

---

## Verification & Provenance

All release binaries and plugin bundles are built on GitHub-hosted runners and published with `SHA256SUMS.txt` plus cryptographic **GitHub Artifact Attestations (Sigstore / SLSA)**.

- [Signing, Checksums & Attestation Verification](docs/signing-and-verification.md)
- [Privacy Policy](docs/privacy-policy.md)

---

## License

Released under the [MIT License](LICENSE).
