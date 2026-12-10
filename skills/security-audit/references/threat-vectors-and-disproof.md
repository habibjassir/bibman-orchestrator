# Threat Vectors & Adversarial Disproof Rubric

Reference checklist for `security-scout` sweeps and `security-auditor` falsification passes.

---

## 1. Seven Audit Domains

### A. Design Gaps & Protocol / State-Machine Bypasses
- **Unanchored or downgradeable state:** Accepting legacy modes, missing digest checks, or trusting workspace files that an untrusted step could overwrite.
- **Baseline / history desynchronization:** Comparing against `HEAD` instead of an immutable `baseCommit`, ignoring staged/renamed/deleted files, or failing to check history continuity after `amend`/`reset`.
- **Cross-engine / cross-module parity drift:** Security checks enforced in one engine or route (`Node.js`) but omitted or subtly weaker in sibling implementations (`TypeScript`, `Rust`, secondary API handlers).
- **TOCTOU & race windows:** Validating a file, token, or permission and later consuming a mutated path, symlink, or concurrent state without re-checking or atomic binding.

### B. Code Vulnerabilities & Memory / Type Safety
- Integer/buffer boundary errors, unchecked parser recursion/unbounded allocation (DoS), prototype pollution (`__proto__`, `constructor.prototype`), catastrophic backtracking regexes (ReDoS) compiled from or evaluated against untrusted input.

### C. Injections (Shell, Flag, Path, Query, Template)
- **Shell & argument/flag injection:** Interpolating untrusted strings into shell strings, OR passing untrusted positional values starting with `-` (`--output=...`, `--upload-pack=...`) into CLI binaries (`git`, `tar`, `ssh`, `rg`) without leading-dash rejection or `--` end-of-options separators.
- **Path traversal & archive extraction:** Joining relative paths without checking `..`, drive letters, NUL bytes, leading slashes, or symlink escape outside the intended destination root.
- **SQL / HTML / SSRF / Deserialization:** Raw query string interpolation, unescaped DOM sinks (`innerHTML`, `dangerouslySetInnerHTML`), `eval` / `new Function` / unsafe YAML or pickle deserialization, unvalidated outbound URLs.

### D. Permissions, Authentication, Authorization & Isolation
- Broken object/tenant-level authorization (IDOR / missing RLS or tenant filter), missing role/tool restrictions on read-only agents (`Write`/`Edit` accidentally enabled), fail-open error handlers returning success on exception.

### E. Secrets & Privacy Hygiene
- Hardcoded API keys, cloud credentials, bearer tokens, private PEM keys, or tracked `.env*` files.
- Leaked developer workstation paths (`C:\Users\<name>`, `/Users/<name>`, `/home/<name>`), personal email addresses, internal hostnames, or account identifiers in code, tests, fixtures, or documentation.

### F. CI / GitHub Actions & Supply-Chain Workflows
- **Script injection in `run:`:** Direct `${{ github.event... }}` or `${{ github.head_ref }}` expansion inside `run:` shell scripts instead of passing via `env:`.
- **`pull_request_target` + head checkout:** Checking out untrusted PR code while running with base-repository secrets or write tokens.
- **Excessive `GITHUB_TOKEN` scope:** `permissions: write-all` or missing top-level `permissions:` declaration.
- **Unpinned third-party actions & artifact poisoning:** Mutable tags (`@main`, `@v1`) on third-party actions in privileged jobs, or downloading/extracting untrusted build artifacts into executable paths.

### G. Error Handling & Verification Integrity
- Swallowed verification exit codes, weakened/skipped security regression tests, or logs/error messages that echo raw secrets back to stdout/stderr or HTTP responses.

---

## 2. The Mandatory 4-Proof Adversarial Disproof Rubric

Before admitting **any** finding into `Confirmed Findings`, attempt to disprove it against every check below:

| Proof | Required Evidence | Immediate Disproof / Drop Trigger |
| :--- | :--- | :--- |
| **1. `path:line` Chain** | Exact entry point (`path:line`) → intermediate transform (`path:line`) → sink / broken invariant (`path:line`). | Any link in the chain is guessed, missing a line citation, or in dead/unreachable code. |
| **2. Guard Check** | Explicit inspection of callers, types, allowlist regexes, argument-array boundaries, or schema validators along the chain. | An upstream validator, allowlist, `spawnSync(bin, [...args])` boundary, or type check already prevents the bad state. |
| **3. Static Trigger Trace** | Minimal concrete input value, git/protocol step sequence, or CI trigger event demonstrating how the invariant breaks (static trace only — never live offensive exploitation). | Trigger requires impossible preconditions (e.g., attacker already controls local process memory or root shell when threat model is repo/CLI input). |
| **4. Root-Cause & `LAW-XX`** | Minimal `ownedFiles` fix location and falsifiable regression invariant (`lawFile`) that fails today and passes once fixed. | Issue depends solely on external infra outside git (move to `External Trust Assumptions`). |

---

## 3. Severity Rubric

- **`Critical`:** Arbitrary code/command execution, protocol/gate bypass allowing tampered verification to seal, live credential/private-key exposure, or `pull_request_target` / CI secret compromise.
- **`High`:** AuthZ/permission boundary bypass, path traversal / arbitrary file overwrite, cross-engine security enforcement gap, SQL/XSS injection, or disabled TLS validation in active paths.
- **`Medium`:** Leaked workstation username/local path, missing CI `permissions:` block, unpinned third-party action in non-release workflow, or bounded DoS/ReDoS vector.
- **`Low`:** Defense-in-depth hardening gap with constrained impact and exact `path:line` evidence.
