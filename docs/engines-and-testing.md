# Gate Engines, Repository Layout & Testing

Every Proofstack gate engine implements the exact same CLI contract and deterministic `workspaceFingerprint` specification defined in [protocol-v1.md](../src/skills/proofstack/references/protocol-v1.md).

---

## 1. Protocol v1 Gate Engines

| Engine | Location | Runtime / Dependencies | Highlights |
| :--- | :--- | :--- | :--- |
| **Node.js 18+** (default) | [`src/skills/proofstack/scripts/gate.mjs`](../src/skills/proofstack/scripts/gate.mjs) | Node.js 18+, zero npm dependencies | Drop-in default (`// @ts-check`); 7 anti-cheat profiles (`generic`, `typescript`, `javascript`, `python`, `rust`, `go`, `java`) and `--scan-mode code-aware` multi-language lexical projection |
| **Native TypeScript** | [`engines/ts/gate.ts`](../engines/ts/gate.ts) | Node.js 22.6+, Bun, or Deno; zero deps | Strictly erasable TypeScript with `--scan-mode code-aware` parity and cross-engine unit/conformance tests (`engines/ts/gate.test.ts`) |
| **Rust CLI** | [`engines/rust/`](../engines/rust/README.md) | Compiled `proofstack-gate`, `std`-only | Zero Cargo dependencies; adds `--scan-mode code-aware` multi-language lexical projection (`lexer.rs`) |

**Engine version.** Receipts record `engine.version`, currently `1.0.0` in the three engines. It is the version of the Protocol v1 implementation, not of the release: it changes when the CLI contract, the receipt format or a verdict changes in a way that is not backward compatible, and always in the three engines at once (`gate.mjs`, `gate.ts` and `Cargo.toml`). To know which release is installed, read `version` in `bibman-bundle.json`.

See [architecture.md](architecture.md) for the four deterministic shields (`lawsIntegrity`, `ownership`, `antiCheat`, `commands`) and [signing-and-verification.md](signing-and-verification.md) for binary verification and Homebrew/Cargo installation.

---

## 2. Repository Directory Layout

```text
CONTRIBUTING.md                  # Contribution workflow, conventions & issue reporting

src/                             # Neutral source (ADR 001); not an installable plugin
├── roles.json                   # Role catalog: skill, tier, access, budget
├── presets.json                 # Model presets per tier
├── manifests/                   # claude.plugin.json, antigravity.plugin.json templates
skills/  (src/skills/)           # Agent Skills (agentskills.io layout)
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
├── security-audit/
│   ├── SKILL.md                 # Read-only 4-proof adversarial security audit workflow
│   ├── references/
│   │   ├── threat-vectors-and-disproof.md # 7 threat domains & 4-proof disproof rubric
│   │   └── report-and-proofstack-bridge.md # Briefs, audit report & Proofstack bugfix bridge
│   └── scripts/
│       └── audit-scan.mjs       # Zero-dependency 0-token static pre-scanner & blueprint CLI
└── telemetry/
    ├── SKILL.md                 # Model visibility & progressive token consumption workflow
    ├── references/
    │   └── transcript-schemas.md # Multi-harness transcript schemas & L0..L4 layers
    └── scripts/
        └── telemetry.mjs        # Zero-dependency Node.js 18+ model & token telemetry CLI

roles/  (src/roles/)             # Neutral role prompts: frontmatter declares access + tier
├── explorer.md                  # Read-only codebase investigator
├── implementer.md               # Scoped Work Unit implementer
├── reviewer.md                  # Read-only diff & contract auditor
├── verifier.md                  # Read-only check & test runner
├── lawgiver.md                  # High-Tier formal spec & Low-Inference Work Packet author
├── worker-lite.md               # Low-Tier bounded worker under deterministic gate
├── formal-auditor.md            # High-Tier read-only receipt & anti-slop auditor
├── security-scout.md            # Read-only security surface & threat-vector scout
└── security-auditor.md          # High-Tier read-only adversarial disproof auditor

build/
├── README.md                    # Bundles, project installs & preset usage
├── build.mjs                    # Zero-dependency build: bundle (claude, antigravity, agents) and install
└── build.test.mjs               # Unit, parity & CLI integration tests

dist/                            # Generated bundles (git-ignored): claude/, antigravity/, agents/

assets/
├── BibmanOrchestratorBanner.jpg # Web-optimized README banner
├── Mr.Orchestrator-Bibman.png   # High-resolution octopus emblem source
├── logo-dark.png                # Soft-medallion octopus emblem for dark mode
└── logo-light.png               # Trimmed transparent octopus emblem for light mode

docs/
├── architecture.md              # Deterministic shields & workflow internals
├── workflows.md                 # Detailed /orchestrator and /proofstack flows
├── installation.md              # Provider setup & portable installer guide
├── engines-and-testing.md       # Gate engines, repo tree & conformance suite commands
├── signing-and-verification.md  # Checksums, Sigstore attestations & source install
├── privacy-policy.md            # Local-only operation & network disclosure
└── roadmap.md                   # Completed increments & planned milestones

engines/
├── conformance/
│   ├── README.md
│   └── run-conformance.mjs      # Shared Protocol v1 black-box test suite
├── ts/
│   ├── README.md
│   ├── tsconfig.json
│   ├── gate.ts                  # Native TypeScript engine
│   └── gate.test.ts             # Unit & cross-engine parity tests
└── rust/
    ├── Cargo.toml               # Zero-dependency Rust CLI engine (`std` only)
    ├── README.md
    └── src/
        ├── main.rs              # CLI subcommands & integration tests
        ├── protocol.rs          # Protocol v1 normalization, diffs, profiles & fingerprint
        ├── lexer.rs             # Multi-language lexer for code-aware scanning
        ├── json.rs              # RFC 8259 parser & serializer
        ├── regex_lite.rs        # Built-in regex engine
        └── sha256.rs            # FIPS 180-4 SHA-256 implementation

packaging/
├── homebrew/
│   ├── proofstack-gate.rb       # Homebrew formula building Rust CLI from source
│   ├── render-formula.mjs       # Deterministic formula renderer
│   └── render-formula.test.mjs  # Renderer unit & CLI tests
└── release/
    ├── pending-binaries.mjs     # Decides if a release can go out while a gate binary is missing
    └── pending-binaries.test.mjs

tests/
├── security-audit.test.mjs      # Pre-scanner rules, masking, --diff & Proofstack blueprint tests
└── telemetry.test.mjs           # Model reconciliation, token estimation & privacy redaction tests

.github/
└── workflows/
    ├── ci.yml                   # PR & main conformance checks (path-filtered Rust job)
    └── rust-release.yml         # Cross-platform binaries + Antigravity plugin zip release
```

---

## 3. Running Conformance & Unit Tests

Run all verification suites locally:

```bash
# Node.js 18+ engine unit & Protocol v1 black-box conformance tests
node --test engines/conformance/run-conformance.mjs

# TypeScript gate unit & cross-engine parity tests
node --test engines/ts/gate.test.ts

# TypeScript engine against shared Protocol v1 conformance suite
PROOFSTACK_ENGINE_CMD="node engines/ts/gate.ts" node --test engines/conformance/run-conformance.mjs

# Multi-provider installer & manifest validation tests
node --test build/build.test.mjs

# Multi-harness model visibility & token telemetry tests
node --test tests/telemetry.test.mjs

# Security audit 0-token pre-scanner & Proofstack bugfix blueprint tests
node --test tests/security-audit.test.mjs

# Homebrew formula renderer unit & CLI tests
node --test packaging/homebrew/render-formula.test.mjs
node --test packaging/release/pending-binaries.test.mjs

# Rust unit tests & release binary conformance
cargo test --manifest-path engines/rust/Cargo.toml
```

In Windows PowerShell, set `PROOFSTACK_ENGINE_CMD` using `$env:PROOFSTACK_ENGINE_CMD='node engines/ts/gate.ts'` before invoking `node --test engines/conformance/run-conformance.mjs`.
