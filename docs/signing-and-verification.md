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
Get-FileHash .\bibman-orchestrator-claude-<version>.zip -Algorithm SHA256
Get-Content .\bibman-orchestrator-claude-<version>.zip.sha256
```

---

## 2. Verify GitHub Artifact Attestation (Sigstore / SLSA)

Confirm cryptographically that a downloaded asset was compiled and packaged directly from the repository's GitHub Actions release workflow:

```bash
gh attestation verify bibman-orchestrator-claude-<version>.zip --repo habibjassir/bibman-orchestrator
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

# Or via Homebrew on macOS / Linux, from a local tap
brew tap-new local/bibman
cp packaging/homebrew/proofstack-gate.rb "$(brew --repository local/bibman)/Formula/"
brew install --build-from-source local/bibman/proofstack-gate
```

The formula builds the tag in its `url`. For another tag, render it again first:

```bash
VERSION=X.Y.Z
curl -fsSL "https://github.com/habibjassir/bibman-orchestrator/archive/refs/tags/v${VERSION}.tar.gz" -o source.tar.gz
SHA256=$( (sha256sum source.tar.gz 2>/dev/null || shasum -a 256 source.tar.gz) | cut -c1-64 )
node packaging/homebrew/render-formula.mjs --version "$VERSION" --sha256 "$SHA256" --out packaging/homebrew/proofstack-gate.rb
```

- Network disclosure and local-only guarantees: [docs/privacy-policy.md](privacy-policy.md)
