# Release Verification & Provenance

GitHub Actions automatically generates **SHA-256 checksums** (`SHA256SUMS.txt`) and cryptographic **Sigstore / SLSA build provenance attestations** on every tagged release. Nobody downloading a release needs to sign anything—verification commands below are completely optional.

---

## 1. Verify SHA-256 Checksum

Confirm a downloaded file matches the exact artifact produced by GitHub Actions:

**Linux / macOS:**

```bash
sha256sum -c SHA256SUMS.txt --ignore-missing
# or on macOS without GNU coreutils:
shasum -a 256 -c proofstack-gate-macos-arm64.sha256
```

**Windows PowerShell:**

```powershell
Get-FileHash .\bibman-orchestrator-antigravity-plugin.zip -Algorithm SHA256
Get-Content .\bibman-orchestrator-antigravity-plugin.zip.sha256
```

---

## 2. Verify GitHub Artifact Attestation (Sigstore / SLSA)

Confirm cryptographically that a downloaded asset was compiled and packaged directly from the repository's GitHub Actions release workflow:

```bash
gh attestation verify bibman-orchestrator-antigravity-plugin.zip --repo habibjassir/bibman-orchestrator
gh attestation verify proofstack-gate-linux-x86_64 --repo habibjassir/bibman-orchestrator
gh attestation verify proofstack-gate-windows-x86_64.exe --repo habibjassir/bibman-orchestrator
gh attestation verify proofstack-gate-macos-arm64 --repo habibjassir/bibman-orchestrator
```

---

## 3. Installing `proofstack-gate` From Source (Zero OS Friction)

Prebuilt `proofstack-gate` binaries currently publish without commercial Authenticode or Apple notarization certificates. To run `proofstack-gate` locally on Windows or macOS without Gatekeeper or SmartScreen prompts, either use the bundled zero-dependency Node.js engine (`skills/proofstack/scripts/gate.mjs`, included in the Antigravity plugin `.zip`) or compile from source:

```bash
# Directly from source with Cargo (Linux / macOS / Windows)
cargo install --path engines/rust

# Or via Homebrew on macOS / Linux (after updating formula sha256 for the target tag)
brew install --build-from-source packaging/homebrew/proofstack-gate.rb
```

- Network disclosure and local-only guarantees: [docs/privacy-policy.md](privacy-policy.md)
