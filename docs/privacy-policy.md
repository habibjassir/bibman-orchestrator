# Privacy Policy

This program will not transfer any information to other networked systems unless specifically requested by the person installing or operating it.

## Scope

This policy applies to all software components published from `https://github.com/habibjassir/bibman-orchestrator` under the [MIT License](../LICENSE), including:

- `proofstack-gate` (`engines/rust/`), including the Windows signed binary `proofstack-gate-windows-x86_64.exe`
- `gate.mjs` (`.claude/skills/proofstack/scripts/gate.mjs`)
- `gate.ts` (`engines/ts/gate.ts`)
- `adapters/install.mjs`

## Local-Only Operation

All `proofstack-gate` engines and helper scripts execute entirely on the local machine:

- **Files read locally:** Source files inside the active working tree, `.proofstack/*.laws.json`, `.proofstack/*.proof.json`, and local `git` CLI state (`git status` / `git diff` / `git rev-parse`).
- **Commands executed locally:** Only the explicit `verifyCommands` configured in the repository's own `.proofstack/*.laws.json` files.
- **No network communication:** `proofstack-gate` contains zero networking code (`std::net` / HTTP clients), zero telemetry, zero analytics, zero crash-reporting uploads, and zero update-check polling.
- **No external services:** No credentials, source code, proof receipts, or host metadata are transmitted to maintainer servers or third-party endpoints.

## Installer and Verification Behavior

Running `adapters/install.mjs` copies preset files solely inside the local workspace specified by the operator. Verification instructions using `sha256sum` or GitHub CLI (`gh attestation verify`) in [docs/signing-and-verification.md](signing-and-verification.md) are optional manual commands invoked explicitly by the person verifying a downloaded release asset.

## Related Policies

- Code signing governance and build provenance: [docs/code-signing-policy.md](code-signing-policy.md)
- Release checksums and attestation verification: [docs/signing-and-verification.md](signing-and-verification.md)
