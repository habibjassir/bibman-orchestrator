# Proofstack Protocol v1 Specification

Authoritative CLI, JSON schema, and deterministic verification contract for all Proofstack gate engines (**Node.js 18+**, **TypeScript**, and **Rust**).

---

## 1. CLI Contract & Exit Codes

Every compliant engine binary/script must implement the following four subcommands:

| Subcommand | Purpose | Exit `0` | Exit `1` | Exit `2` |
| :--- | :--- | :--- | :--- | :--- |
| `init-laws` | Hash `lawFiles`, validate disjointness, write `.laws.json` | `LAWS_FROZEN` | — | Config/validation/missing-file error |
| `verify` | Run Shields 1–4, compute `workspaceFingerprint`, write `.proof.json` | `ALL_LAWS_HOLD` | `GATE_FAILED` | Config/invalid-manifest/non-git error |
| `check-receipt` | Re-verify manifest hash, law integrity, ownership, and `workspaceFingerprint` | `VALID` | `STALE_OR_INVALID` | Config/corrupt-receipt error |
| `profiles` | Print built-in anti-cheat profiles and rule IDs | Success | — | Invalid flags |

### Standard Flags

- `init-laws --from-spec <spec.json> [--scan-mode line|code-aware] [--out <laws.json>] [--cwd <dir>] [--json]`
  - Optional flag overrides: `--task`, `--playbook`, `--profile` (repeatable), `--laws-file` (repeatable), `--owned` (repeatable), `--allowlist` (repeatable), `--cmd <name=cmd>` (repeatable), `--law <id=statement>` (repeatable), `--max-diff-lines <int>`, `--scan-mode <line|code-aware>`.
- `verify --laws <laws.json> [--expected-laws-sha256 <sha256>] [--scan-mode line|code-aware] [--out <proof.json>] [--cwd <dir>] [--run-commands-always] [--json]`
- `check-receipt --laws <laws.json> --proof <proof.json> [--expected-laws-sha256 <sha256>] [--cwd <dir>] [--json]`
- `profiles [--json]`

Default `--out` paths:
- `init-laws`: `.proofstack/<taskId>.laws.json`
- `verify`: replace trailing `.laws.json` with `.proof.json`, otherwise `<lawsPath>.proof.json`.

---

## 2. Path Normalization & Disjointness Rules

1. **POSIX Normalization (`normalizeRelPath`):**
   - Convert backslashes `\` to `/`.
   - Reject empty paths, leading `/`, Windows drive prefixes (`^[a-zA-Z]:`), or `..` escaping the workspace root (exit `2`).
   - Collapse `.` and redundant `/` segments and strip trailing `/`.
2. **Self-Exclusion:** Paths equal to `.proofstack` or prefixed by `.proofstack/` are excluded from `git status` ownership checks and `workspaceFingerprint`.
3. **Strict Disjointness:** The intersection of normalized `lawFiles` paths and normalized `ownedFiles` paths **must be empty**. Any overlap is a hard error (exit `2`) in both `init-laws` and `verify`.

---

## 3. Input Spec & `.laws.json` Schema (`schemaVersion: "1.0"`)

### Spec Input (`--from-spec`)

```json
{
  "taskId": "feat-rate-limiter",
  "playbook": "feature",
  "profiles": ["generic", "typescript"],
  "lawFiles": ["tests/rate-limiter.law.test.ts"],
  "ownedFiles": ["src/rate-limiter.ts"],
  "allowlistPaths": [],
  "extraAntiCheatRules": [],
  "scanMode": "line",
  "laws": [
    { "id": "LAW-01", "statement": "Requests exceeding limit within window return allowed=false" }
  ],
  "verifyCommands": [
    { "name": "typecheck", "cmd": "npx tsc --noEmit", "timeoutMs": 120000 },
    { "name": "law-tests", "cmd": "node --test tests/rate-limiter.law.test.ts" }
  ],
  "maxDiffLines": 250
}
```

### Frozen Manifest (`.proofstack/<taskId>.laws.json`)

`init-laws` computes lowercase hexadecimal SHA-256 over the raw bytes of each file in `lawFiles`, sorts path arrays lexicographically (codepoint order), and writes:

```json
{
  "schemaVersion": "1.0",
  "taskId": "feat-rate-limiter",
  "playbook": "feature",
  "createdAt": "2026-12-07T21:30:00.000Z",
  "baseCommit": "<40-hex-or-null>",
  "profiles": ["generic", "typescript"],
  "lawFiles": [
    { "path": "tests/rate-limiter.law.test.ts", "sha256": "<64-hex>" }
  ],
  "ownedFiles": ["src/rate-limiter.ts"],
  "allowlistPaths": [],
  "extraAntiCheatRules": [],
  "scanMode": "line",
  "laws": [
    { "id": "LAW-01", "statement": "Requests exceeding limit within window return allowed=false" }
  ],
  "verifyCommands": [
    { "name": "typecheck", "cmd": "npx tsc --noEmit", "timeoutMs": 120000 },
    { "name": "law-tests", "cmd": "node --test tests/rate-limiter.law.test.ts" }
  ],
  "maxDiffLines": 250
}
```

---

## 4. The Four Deterministic Shields (`verify`)

### Shield 1 — `lawsIntegrity`
- Reads each `lawFiles` entry from disk and compares raw-byte SHA-256 against its frozen `sha256`.
- When `--expected-laws-sha256 <sha256>` is passed to `verify`, also verifies the SHA-256 of the `.laws.json` manifest itself (`anchorStatus: "ANCHORED"`); otherwise marks the receipt `UNANCHORED` and emits a warning. Manifest mismatch records a `manifest_hash_mismatch` violation (`TAMPERED`).
- Symbolic links on any workspace path segment of a `lawFile` (or tracked as git mode `120000`) fail both `init-laws` (exit `2`) and Shield 1 (`symlink_violation`, never hashing or following the link target).
- Status: `"INTACT"` if all match; `"TAMPERED"` otherwise, with violations `{ path, reason: "missing" | "hash_mismatch" | "manifest_hash_mismatch" | "symlink_violation", expectedSha256, actualSha256 }`.

### Shield 2 — `ownership`
- Anchors baseline comparison to `baseCommit` stored in `.laws.json` (falling back to `"legacy-HEAD"` only when older manifests omit `baseCommit`, surfaced in the receipt so auditors can reject downgrades).
- Verifies commit history continuity via `git merge-base --is-ancestor <baseCommit> HEAD`. Rewriting, resetting, or amending `baseCommit` sets `historyStatus: "DIVERGED"` and fails with `"VIOLATION"` (`GATE_FAILED`, exit `1`).
- Runs `git status --porcelain -uall` AND (when `baselineMode === "baseCommit"`) `git diff --name-status --no-renames <baseCommit> --` (or the standard empty-tree SHA `4b825dc642cb6eb9a060e54bf8d69288fbee4904` when `baseCommit` is `null`), filtering out `.proofstack/**`. This closes committed, staged, renamed, and untracked workspace bypasses alike.
- Uncommitted `lawFiles` whose on-disk SHA-256 still matches the frozen digest in Shield 1 remain allowed; modified/deleted/renamed `lawFiles` fail both Shield 1 and Shield 2.
- Symbolic links (workspace segments inspected via `lstat`/`symlink_metadata` or git mode `120000` index entries) in `ownedFiles` or changed paths are recorded in `symlinkViolations` and always fail Shield 2 (`VIOLATION`), even if listed in `ownedFiles`.
- Status: `"CLEAN"` iff history is valid AND every non-intact-law changed/untracked path is in `ownedFiles` AND not in `lawFiles` AND `symlinkViolations` is empty; `"VIOLATION"` otherwise, listing sorted `changedFiles`, `unauthorizedFiles`, `symlinkViolations`, `baselineMode`, `historyStatus`, and `historyReason`.
- **Known limitation:** Files matched by `.gitignore` do not appear in `git status` or `git diff`, so ignored paths remain outside Shield 2.

### Shield 3 — `antiCheat`
- Loads rules from requested `profiles` plus `extraAntiCheatRules` (unknown profile or invalid regex exits `2`).
- Supports optional `scanMode` (`"line"` default; `"code-aware"` supported across **all three engines** — Node.js, TypeScript, and Rust — via multi-language lexical projection so code rules ignore comments/strings and comment-directive rules ignore strings). Custom rules in `extraAntiCheatRules` may optionally specify `"target": "code" | "comment" | "any"`.
- For each `ownedFile` changed in `git status` or `git diff --name-status <baseCommit>`:
  - **Symlink guard:** Any `ownedFile` resolving to a symbolic link or git mode `120000` is flagged with `ruleId: "gate-symlink"` without reading outside the workspace.
  - **Untracked (`??`) or unborn `HEAD`:** read full file, count all lines toward `diffLines`, and scan lines `1..N`.
  - **Tracked modified/staged/committed:** run `git diff <baseCommit> --unified=0 --no-color -- <file>` (falling back to `HEAD` only in `legacy-HEAD` mode), count `added + removed` lines toward `diffLines`, and scan **only added lines** (`+` inside `@@` hunks) with 1-based new-file line numbers.
- Files matching `allowlistPaths` (exact path or `dir/**` prefix) still count toward `diffLines` but skip regex scanning.
- Status: `"CLEAN"` iff `findings.length === 0` AND (`maxDiffLines === null || diffLines <= maxDiffLines`); `"VIOLATION"` otherwise.

### Shield 4 — `commands`
- If Shields 1–3 failed and `--run-commands-always` is not set: `status = "SKIPPED"`, `skippedReason = "static_gates_failed"`, `results = []`.
- Otherwise, execute `verifyCommands` sequentially in `cwd` (`shell: true`, default timeout `120000` ms), capturing `name`, `cmd`, `exitCode`, `passed`, `durationMs`, `stdoutTail` (last 4000 chars), `stderrTail` (last 4000 chars). A failed command also gets `failureLines`: up to 12 lines, 200 characters each, that say what failed. They are the lines with a failure marker (`not ok`, `FAIL`, `✖`, `✗`, `Error`, `error:`, `panicked`, `ETIMEDOUT`, `timed out`) in the whole output, without passing tests (`ok …`, `# Subtest…`, `✔`) and the TAP lines `name: …` and `error: |-`; or its last non-empty lines when there are none. The text output prints them under the command.
- Status: `"PASS"` iff all commands exit `0` (including when `verifyCommands` is empty); `"FAIL"` otherwise.

---

## 5. Receipt Schema (`.proofstack/<taskId>.proof.json`) & `workspaceFingerprint`

### `workspaceFingerprint` Algorithm (Cross-Engine Deterministic)

1. Compute `lawsManifestSha256` = lowercase hex SHA-256 of the raw bytes of `.laws.json`.
2. Take `changedFiles` from Shield 2 (uncommitted status union baseline diff against `baseCommit`, excluding `.proofstack/**`), deduplicate, and sort in ascending byte/codepoint order (`a < b`).
3. Build UTF-8 payload (including `HEAD\0<headCommit_or_UNBORN>\n` in `baseCommit` mode so post-verify commits invalidate the receipt, `SYMLINK\0<segment>\0<target>` for symbolic links including dangling symlinks without following targets, `DIR` for directories, and `DELETED` for missing paths):
   ```text
   <lawsManifestSha256>\n
   HEAD\0<headCommit>\n
   <relPath1>\0<sha256_or_DIR_or_SYMLINK_or_DELETED>\n
   <relPath2>\0<sha256_or_DIR_or_SYMLINK_or_DELETED>\n
   ```
4. `workspaceFingerprint` = lowercase hex SHA-256 of that UTF-8 payload.

### Receipt Output

```json
{
  "schemaVersion": "1.0",
  "engine": { "name": "node-gate", "version": "1.0.0", "runtime": "node v22.x.x" },
  "taskId": "feat-rate-limiter",
  "verifiedAt": "2026-12-07T21:35:00.000Z",
  "lawsPath": ".proofstack/feat-rate-limiter.laws.json",
  "lawsManifestSha256": "<64-hex>",
  "verdict": "ALL_LAWS_HOLD",
  "workspaceFingerprint": "<64-hex>",
  "shields": {
    "lawsIntegrity": { "status": "INTACT", "violations": [] },
    "ownership": { "status": "CLEAN", "changedFiles": [], "unauthorizedFiles": [], "symlinkViolations": [] },
    "antiCheat": { "status": "CLEAN", "diffLines": 42, "maxDiffLines": 250, "findings": [] },
    "commands": { "status": "PASS", "skippedReason": null, "results": [] }
  }
}
```

`verdict` is `"ALL_LAWS_HOLD"` iff `lawsIntegrity.status === "INTACT"`, `ownership.status === "CLEAN"`, `antiCheat.status === "CLEAN"`, and `commands.status === "PASS"`. Otherwise `"GATE_FAILED"`.

---

## 6. Built-In Anti-Cheat Profiles

| Profile | Rule IDs |
| :--- | :--- |
| `generic` | `gen-skip-test`, `gen-only-test`, `gen-todo-stub` |
| `typescript` | `ts-ignore`, `ts-expect-error`, `ts-nocheck`, `ts-as-any`, `ts-eslint-disable` |
| `javascript` | `js-eslint-disable` |
| `python` | `py-type-ignore`, `py-noqa`, `py-pytest-skip`, `py-unittest-skip`, `py-not-implemented` |
| `rust` | `rs-unsafe`, `rs-allow-attr`, `rs-ignore-test`, `rs-todo-macro` |
| `go` | `go-nolint`, `go-skip-test` |
| `java` | `java-suppress-warnings`, `java-disabled-test` |
