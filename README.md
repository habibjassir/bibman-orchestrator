<p align="center">
  <a>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
      <img alt="Bibman Orchestrator — Multi-Agent Skills Pack" src="assets/banner-light.svg" width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Skills-Orchestrator_%2B_Proofstack-B8924A?style=for-the-badge&labelColor=1A2538" alt="Skills: Orchestrator + Proofstack" />
  <img src="https://img.shields.io/badge/Subagents-7_Specialized-5E6D61?style=for-the-badge&labelColor=1A2538" alt="7 Specialized Subagents" />
  <img src="https://img.shields.io/badge/Verification-Deterministic_Gate_v1-B57852?style=for-the-badge&labelColor=1A2538" alt="Deterministic Gate v1" />
  <img src="https://img.shields.io/badge/Safety-Immutable_LAWS_%2B_Approval_Gate-3B5B8A?style=for-the-badge&labelColor=1A2538" alt="Immutable LAWS and Approval Gate" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2E6F5E?style=for-the-badge&labelColor=1A2538" alt="MIT License" /></a>
</p>

A drop-in multi-agent orchestration and formal-first verification skills pack. It combines **`/orchestrator`** (dependency-ordered parallel waves, strict file ownership, approval gates, and independent review) with **`/proofstack`** (harness-agnostic `LAWS`/`PROOF` separation, low-inference work packets for lower-quota models, and a zero-token deterministic gate engine).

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
.claude/
├── agents/
│   ├── explorer.md              # Read-only codebase investigator
│   ├── implementer.md           # Scoped Work Unit implementer
│   ├── reviewer.md              # Read-only diff & contract auditor
│   ├── verifier.md              # Read-only check & test runner
│   ├── lawgiver.md              # High-Tier formal spec & Low-Inference Work Packet author
│   ├── worker-lite.md           # Low-Tier bounded worker under deterministic gate
│   └── formal-auditor.md        # High-Tier read-only receipt & anti-slop auditor
└── skills/
    ├── orchestrator/
    │   ├── SKILL.md
    │   └── references/
    │       ├── coordination-patterns.md
    │       ├── delegation-templates.md
    │       └── verification-checklist.md
    └── proofstack/
        ├── SKILL.md             # Harness-agnostic workflow (High-Tier / Low-Tier / Read-Only)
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
            └── gate.mjs         # Default Node.js 18+ gate engine (0 external deps)

engines/
└── conformance/
    ├── README.md
    └── run-conformance.mjs      # Shared Protocol v1 black-box test suite
```

---

## Installation

### Project-Level (Recommended for Teams)

Copy `.claude/` into the root of your target repository and ensure `.proofstack/` is ignored in `.gitignore`:

```bash
cp -r .claude /path/to/your-project/
echo ".proofstack/" >> /path/to/your-project/.gitignore
```

### Global Installation

```bash
mkdir -p ~/.claude/skills ~/.claude/agents
cp -r .claude/skills/orchestrator ~/.claude/skills/
cp -r .claude/skills/proofstack ~/.claude/skills/
cp .claude/agents/*.md ~/.claude/agents/
```

For other Open Agent Skills runners, see [.claude/skills/proofstack/references/harness-adapters.md](.claude/skills/proofstack/references/harness-adapters.md).

---

## Gate Engine & Conformance Tests

The default gate engine (`.claude/skills/proofstack/scripts/gate.mjs`) requires **Node.js 18+** and **zero npm dependencies**. Built-in anti-cheat profiles cover `generic`, `typescript`, `javascript`, `python`, `rust`, `go`, and `java`.

Run the shared Protocol v1 conformance suite:

```bash
node --test engines/conformance/run-conformance.mjs
```

### Multi-Engine Roadmap (Protocol v1)
- **Node.js 18+ (`gate.mjs`):** Included drop-in engine (`// @ts-check`, zero dependencies).
- **TypeScript (`engines/ts/`):** Planned native TypeScript engine (Node 22.6+ / Bun / Deno) verified against `engines/conformance/`.
- **Rust (`engines/rust/`):** Planned compiled CLI engine (`proofstack-gate`) verified against `engines/conformance/` and distributed via GitHub Actions.

---

## Documentation

- Technical architecture & deterministic shields: [docs/architecture.md](docs/architecture.md)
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

## License

Released under the [MIT License](LICENSE).
