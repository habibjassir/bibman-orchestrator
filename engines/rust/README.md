# Proofstack Rust CLI Gate Engine

Zero-dependency compiled **Rust** implementation of **Protocol v1** ([protocol-v1.md](../../.claude/skills/proofstack/references/protocol-v1.md)), using only the Rust standard library (`std`).

## Design

- **Empty `[dependencies]`:** Built-in FIPS 180-4 SHA-256, RFC 8259 JSON parser/serializer, pure-Rust regex engine, and UTC ISO-8601 clock without external crates.
- **Drop-in Protocol v1 parity:** Implements `init-laws`, `verify`, `check-receipt`, and `profiles` with identical exit codes (`0`, `1`, `2`), JSON schemas, anti-cheat rules, and `workspaceFingerprint`.

## Build & Test

Run unit tests:

```bash
cargo test --manifest-path engines/rust/Cargo.toml
```

Build and validate against the shared Protocol v1 conformance suite:

```bash
cargo build --manifest-path engines/rust/Cargo.toml
PROOFSTACK_ENGINE_CMD="./engines/rust/target/debug/proofstack-gate" node --test engines/conformance/run-conformance.mjs
```

On Windows PowerShell:

```powershell
cargo build --manifest-path engines/rust/Cargo.toml
$env:PROOFSTACK_ENGINE_CMD = "engines/rust/target/debug/proofstack-gate.exe"
node --test engines/conformance/run-conformance.mjs
Remove-Item Env:PROOFSTACK_ENGINE_CMD
```

## Release Binaries

Cross-platform release binaries are built by GitHub Actions (`.github/workflows/rust-release.yml`) on `v*` tags or manual workflow dispatch.
