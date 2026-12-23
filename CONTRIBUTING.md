# Contributing to Bibman Orchestrator

Contributions, bug reports, conformance cases, new harness presets, and documentation improvements are welcome. Please follow the conventions below so every engine, skill, and package stays deterministic and dependency-free.

---

## 1. Branch & Pull Request Workflow

- **`main`:** Published releases only.
- **`develop`:** Integration branch for all upcoming changes.
- **Working branches:** Branch off `develop` using clear prefixes:
  - `feature/<short-name>` — new capabilities or presets
  - `fix/<short-name>` — bug fixes
  - `docs/<short-name>` — documentation and README improvements
  - `ci/<short-name>` / `chore/<short-name>` — workflow or maintenance changes
- **Pull requests:** Open PRs targeting **`develop`** (never directly to `main`). Include a concise summary of what changed, why, and the exact test commands and counts you observed locally.

---

## 2. Commit & Code Conventions

### Commit Messages
Follow [Conventional Commits](https://www.conventionalcommits.org/) in English with an imperative subject line of **72 characters or fewer**:
- Types: `feat`, `fix`, `docs`, `chore`, `ci`, `refactor`, `test`
- Examples: `feat(adapters): add cursor preset`, `fix(rust): handle quoted rename paths`, `docs(readme): clarify quick start`

### Engineering & Zero-Dependency Rules
1. **Zero external runtime dependencies:** Gate engines (`src/skills/proofstack/scripts/gate.mjs`, `engines/ts/gate.ts`, `engines/rust/`) and `build/build.mjs` must rely strictly on Node.js built-ins or Rust `std` — no `npm` packages or external crates.
2. **Protocol v1 cross-engine parity:** Behavioral changes to `init-laws`, `verify`, `check-receipt`, `profiles`, exit codes, or `workspaceFingerprint` must be reflected consistently across Node.js, TypeScript, and Rust engines and verified by [engines/conformance/run-conformance.mjs](engines/conformance/run-conformance.mjs).
3. **Strict diff scope:** Keep pull requests focused on one logical change; avoid unrelated formatting or sweeping refactors across untouched files.
4. **Neutral source layout:** Edit skills under [`src/skills/`](src/skills/) and role definitions under [`src/roles/`](src/roles/). Role frontmatter declares `access` and `tier` (matching [`src/roles.json`](src/roles.json)) and never `tools` or `model`; `build/build.mjs` derives them per harness. Inside skills, keep gate commands using the bundle-relative `skills/proofstack/scripts/gate.mjs` so the build can rewrite them per target. Build bundles with `node build/build.mjs bundle --target claude|antigravity|agents` (output in `dist/`, not committed).
5. **Privacy & clean commits:** Never commit secrets, tokens, personal emails, or local workstation paths (`C:\Users\...`, `/Users/...`, `/home/...`).

---

## 3. Running Tests Before Opening a PR

Run all applicable suites from [`.github/workflows/ci.yml`](.github/workflows/ci.yml) before opening a PR:

```bash
node --test engines/conformance/run-conformance.mjs
node --test engines/ts/gate.test.ts
PROOFSTACK_ENGINE_CMD="node engines/ts/gate.ts" node --test engines/conformance/run-conformance.mjs
node --test build/build.test.mjs
node --test tests/telemetry.test.mjs
node --test tests/security-audit.test.mjs
node --test tests/links.test.mjs
node --test packaging/homebrew/render-formula.test.mjs
node --test packaging/release/pending-binaries.test.mjs
```

If you modify `engines/rust/` or `engines/conformance/`, also verify the Rust crate:

```bash
cargo test --manifest-path engines/rust/Cargo.toml
cargo build --manifest-path engines/rust/Cargo.toml
PROOFSTACK_ENGINE_CMD="./engines/rust/target/debug/proofstack-gate" node --test engines/conformance/run-conformance.mjs
```

Do not skip, delete, or weaken existing conformance checks to make a build pass.

---

## 4. Reporting Bugs & Proposing Improvements

[GitHub Issues](https://github.com/habibjassir/bibman-orchestrator/issues/new/choose) has two forms: **Bug report** and **Feature or requirement**. Blank issues are disabled.

### Bug Reports
The bug form asks for:
- **Component:** Skill prompt (`src/skills/`), roles, bundle build (`build/build.mjs`), doctor, or gate engine (`node` / `ts` / `rust`)
- **Harness and version:** the harness, the release tag and the zip you installed, plus the output of `node scripts/doctor.mjs` from the installed bundle
- **Environment:** OS, Node.js version, and Rust toolchain version (if applicable)
- **Minimal reproduction:** Exact command run and minimal `.laws.json` / workspace setup
- **Observed vs. expected output:** Exit code, JSON receipt status, or error message

### Feature Proposals & Anti-Cheat Profiles
Use the **Feature or requirement** form: describe the problem, the behavior you want, and how a test would show it works. For new presets, harness targets, or language anti-cheat profiles, describe the target directory/config conventions and concrete false-positive or false-negative examples you want covered by unit and conformance tests.

### Security or Privacy Issues
Never post tokens, private data, or personal machine details in public issues or diffs. Review [docs/privacy-policy.md](docs/privacy-policy.md) for the project's strict local-only network guarantees.
