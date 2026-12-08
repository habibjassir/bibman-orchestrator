# Code Signing Policy

> **Status:** Windows Authenticode signing is currently not configured on published releases. All release binaries and plugin bundles ship with `SHA256SUMS.txt` and cryptographic GitHub Artifact Attestations (Sigstore / SLSA). The policy below establishes vendor-neutral governance requirements if a future Authenticode certificate integration is enabled.

## Scope

This policy governs release artifact integrity and any future Windows Authenticode signing for official builds published from `https://github.com/habibjassir/bibman-orchestrator` under the [MIT License](../LICENSE):

- **Release Binaries:** `proofstack-gate-linux-x86_64`, `proofstack-gate-windows-x86_64.exe`, `proofstack-gate-macos-arm64` (built from `engines/rust/`)
- **Plugin Bundle:** `bibman-orchestrator-antigravity-plugin.zip`
- **Purpose:** Deterministic verification gate binary and portable skills pack that run strictly locally with zero external network communication.

## Build Integrity and Provenance

Official release assets are produced exclusively under the following conditions:

1. **Public Source & Tagged Releases:** Builds run solely from tagged commits on the public `habibjassir/bibman-orchestrator` repository via [`.github/workflows/rust-release.yml`](../.github/workflows/rust-release.yml).
2. **Hosted CI Runners Only:** Binaries are compiled exclusively on GitHub-hosted runners, never on local maintainer workstations.
3. **Automated Conformance Before Publishing:** Prior to staging release assets, the workflow runs `engines/conformance/run-conformance.mjs` to validate compiled binaries against Protocol v1.
4. **Checksums & Build Provenance:** Every release publishes per-artifact `.sha256` files, consolidated `SHA256SUMS.txt`, and Sigstore/SLSA build provenance attestations (`actions/attest-build-provenance@v2`). See [docs/signing-and-verification.md](signing-and-verification.md) for verification instructions.

## Access Control and Credential Hygiene

1. **Protected Branches & Review:** Code merged into `develop` and `main` passes CI conformance checks (`ci.yml`) and maintainer review (`habibjassir`).
2. **Approval Separation:** If an external certificate authority or cloud signing service is configured in the future, signing approval accounts require multi-factor authentication (MFA) and apply solely to tagged release builds triggered from GitHub Actions.
3. **No Plaintext Credentials:** Any signing secrets or API tokens must be stored strictly as encrypted GitHub Actions repository secrets and never committed to source control or printed in workflow logs.

## Privacy Policy

Network behavior and data-handling guarantees for all artifacts distributed by this project are documented in [docs/privacy-policy.md](privacy-policy.md).
