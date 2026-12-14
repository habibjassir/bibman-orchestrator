# Privacy Policy

This program will not transfer any information to other networked systems unless specifically requested by the person installing or operating it.

## Scope

This policy applies to all software components published from `https://github.com/habibjassir/bibman-orchestrator` under the [MIT License](../LICENSE), including:

- `proofstack-gate` (`engines/rust/`), including the Windows binary `proofstack-gate-windows-x86_64.exe`
- `gate.mjs` (`src/skills/proofstack/scripts/gate.mjs`)
- `gate.ts` (`engines/ts/gate.ts`)
- `telemetry.mjs` (`src/skills/telemetry/scripts/telemetry.mjs`)
- `audit-scan.mjs` (`src/skills/security-audit/scripts/audit-scan.mjs`)
- `build/build.mjs`
- `doctor.mjs` (`src/doctor/doctor.mjs`, shipped in each bundle as `scripts/doctor.mjs`): reads only the bundle's own files and the `CLAUDECODE` environment variable
- `ship.mjs` (`src/skills/orchestrator/scripts/ship.mjs`): runs local `git` commands from a JSON spec. Its `push` and `pr` steps send the branch to the repository's configured remote and open a pull request with the GitHub CLI (`gh`), and they run only when the person operating it asks for them.
- `bibman-hook.mjs` (`src/hooks/claude-hook.mjs` for Claude Code and `src/hooks/antigravity-hook.mjs` for Antigravity, shipped in each plugin bundle as `scripts/bibman-hook.mjs`): reads the tool-call data the harness passes to the hook and the plugin's own `agents/` folder, and writes only one small per-session run file (`runs/<session id>.json`) in the plugin's data folder (`CLAUDE_PLUGIN_DATA` or `PLUGIN_DATA`) or the system temp folder. It writes nothing into the project and makes no network calls.

## Local-Only Operation

All `proofstack-gate` engines and helper scripts execute entirely on the local machine:

- **Files read locally:** Source files inside the active working tree, `.proofstack/*.laws.json`, `.proofstack/*.proof.json`, and local `git` CLI state (`git status` / `git diff` / `git rev-parse` / `git ls-files`). `audit-scan.mjs` operates strictly read-only inside the target workspace and masks any matched secret prefix or workstation username (`<REDACTED_SECRET>`, `<REDACTED_USER>`) in its output. `telemetry.mjs` reads only the target workspace and explicit `--transcript <path>` files by default; scanning local harness session folders (`~/.gemini`, `~/.claude`, `~/.codex`) occurs strictly when the operator explicitly passes `--discover-local`, and all workstation home paths are automatically redacted as `<HOME>/...` unless `--raw-paths` is requested locally.
- **Commands executed locally:** Only the explicit `verifyCommands` configured in the repository's own `.proofstack/*.laws.json` files.
- **No network communication:** `proofstack-gate` contains zero networking code (`std::net` / HTTP clients), zero telemetry, zero analytics, zero crash-reporting uploads, and zero update-check polling.
- **No external services:** No credentials, source code, proof receipts, or host metadata are transmitted to maintainer servers or third-party endpoints.

## Installer and Verification Behavior

Running `build/build.mjs` copies preset files solely inside the local workspace specified by the operator. Verification instructions using `sha256sum` or GitHub CLI (`gh attestation verify`) in [docs/signing-and-verification.md](signing-and-verification.md) are optional manual commands invoked explicitly by the person verifying a downloaded release asset.

## Related Policies

- Release checksums, provenance attestations & verification: [docs/signing-and-verification.md](signing-and-verification.md)
