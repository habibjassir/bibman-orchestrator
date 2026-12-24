# Build: Harness Bundles, Project Installs & Model Presets

`build/build.mjs` turns the neutral source in `src/` ([ADR 001](../docs/decisiones/001-harness-specific-bundles.md)) into one bundle per harness. That is the main path, and what each release publishes as a zip. For a project that needs the files inside it, `install` copies the skills into `.claude/`, `.agents/skills/` (Open Agent Skills), or both. Both commands take model-provider presets, rewrite the gate command, and select the gate engine.

---

## Commands

### Build a Harness Bundle

```bash
node build/build.mjs bundle --target claude        # dist/claude: .claude-plugin/plugin.json, skills/, agents/
node build/build.mjs bundle --target antigravity   # dist/antigravity: plugin.json, skills/, agents/
node build/build.mjs bundle --target agents        # dist/agents: .agents/skills/, .agents/roles.json
```

- Each bundle carries only its own harness manifest and tool names.
- `--out <dir>` writes elsewhere. An existing non-empty output folder is replaced only inside `dist/`; outside it, the build refuses.
- `--skills`, `--preset`, the model overrides, `--dry-run`, and `--json` work as in `install`.
- `--engine` takes `node` or `ts`. A bundle must work on its own and does not ship the `proofstack-gate` binary, so `--engine rust` is refused (exit 2).

### Role Frontmatter and Tool Translation

`src/roles/<role>.md` declares `name`, `description`, `access` and `tier`; `access` and `tier` must match `src/roles.json`. The build adds `model` (from the tier) and the tools. For Claude Code it also adds `maxTurns` (twice the role's `budget.maxSteps`, never under 20), `effort`, and `omitClaudeMd: true` for roles with `omitProjectInstructions` in `src/roles.json`:

| access | Claude Code `tools` / `disallowedTools` | Antigravity `tools` |
| :--- | :--- | :--- |
| `read-only` | `Read, Grep, Glob` / `Write, Edit, NotebookEdit, Bash` | `read_file` |
| `read-only-exec` | `Read, Grep, Glob, Bash` / `Write, Edit, NotebookEdit` | `read_file, run_command` |
| `owned-write`, `law-write` | `Read, Write, Edit, Glob, Grep, Bash` | `read_file, write_file, edit_file, run_command` |

Antigravity agents get `mainAgent: false` and `subagent: true`. `maxTurns` has no Antigravity equivalent, so it is not emitted; the bundle marker records that as a note, which the doctor prints.

### Bundle Guards

- **Harness marker:** every bundle carries `bibman-bundle.json` (`harness`, `name`, `version`, `notes`), in the bundle root or in `.agents/` for `agents`.
- **Build-time validation:** after writing a bundle, the build checks that it holds only its own harness's manifest and tool names, and exits 2 otherwise (`validateBundle` in `src/doctor/doctor.mjs`).
- **Script paths:** before writing anything, `bundle` and `install` check that every `skills/<skill>/scripts/<file>` path in the skills, notes and agents exists in the layout and matches the chosen gate engine. Otherwise they exit 2 and list the paths.
- **Doctor:** `scripts/doctor.mjs` ships in every bundle. It re-runs the validation and compares the bundle's harness with the running one (`--harness`, `CLAUDECODE=1`, or an install path under `.gemini/` or `.claude/`). Statuses: `OK`, `OK_HARNESS_NOT_DETECTED`, `HARNESS_MISMATCH`, `INVALID_BUNDLE`. With `--roles <role,role>` it also checks that those roles are installed and declare a model; the workflow skills run it as their preflight (ADR 003).
- **Run guard (Claude Code & Antigravity):** Claude Code ships `hooks/hooks.json` and Antigravity ships root `hooks.json`, both running `scripts/bibman-hook.mjs` with `scripts/guard-core.mjs` and `scripts/guard-state.mjs`. The doctor reports either plugin bundle without its hook files as `INVALID_BUNDLE`.
- **Claude marketplace:** the Claude bundle includes `.claude-plugin/marketplace.json` (marketplace `bibman`, plugin source `./`, version pinned to the plugin manifest).

### Per-Role Models (`bibman.config.json`)

Pass a project config to `bundle` or `install` with `--config <path>` to choose the model of each role:

```json
{
  "schemaVersion": "1.0",
  "preset": "default",
  "tiers": { "highTier": "inherit", "midTier": "sonnet" },
  "roles": {
    "reviewer": { "model": "opus" },
    "explorer": { "model": "qwen2.5-coder:14b", "effort": "low" }
  }
}
```

- **Precedence, highest first:**
  1. `roles.<role>.model`;
  2. a tier set by `--high-model`/`--mid-model`/`--low-model`/`--readonly-model`;
  3. `tiers.<tier>` in the config;
  4. the preset (`--preset` wins over the config `preset`).

  A preset without `midTier` uses whatever `highTier` resolved to.
- **`modelSource`:** every resolved role carries `role`, `tier`, or `preset`. It is written to `.agents/roles.json` and reported in the build's `--json` output (`roleModels`); `/telemetry models` shows it.
- **Effort:** `roles.<role>.effort` (`low`, `medium`, `high`, `xhigh` or `max`) wins over the role catalog's `effort` in `src/roles.json`. It is written as `effort` in Claude Code agent files and into `roles.json`. Antigravity agents have no effort field.
- **Validation:** an unknown key, preset, tier, role, or effort, an empty model, or a role entry with anything but `model` and `effort` is a configuration error (exit 2).
- **At run time,** the doctor can change models but not effort, with `--models` or the project's `.bibman/models.json`:

  ```json
  { "schemaVersion": "1.0", "tiers": { "midTier": "opus" }, "roles": { "reviewer": { "model": "haiku" } } }
  ```

  Every plugin bundle ships its resolved table as `roles.json` at the bundle root. The doctor reads it, and writes the run's table to `.bibman/models.resolved.json` for `/telemetry`.

### List Built-In Presets

```bash
node build/build.mjs list-presets --json
```

### Install Into a Target Project

```bash
# Default .claude/ layout with repository defaults
node build/build.mjs install --dest /path/to/project --target claude --preset default

# Portable .agents/skills/ layout using OpenAI tiers and native TypeScript gate engine
node build/build.mjs install --dest /path/to/project --target open-skills --preset openai --engine ts

# Dual layout with local open-weights models
node build/build.mjs install --dest /path/to/project --target dual --preset local-oss

# Override individual tiers on top of any preset, with the Rust gate engine already on the PATH
node build/build.mjs install --dest /path/to/project --target dual --preset default --low-model fast-model-id --engine rust
```

### Flags

- `--dest <path>`: Target project root or plugin output directory (required).
- `--target claude|open-skills|dual|antigravity`: Output layout (`claude` default). `antigravity` writes the same plugin as `bundle --target antigravity`.
- `--skills all|proofstack|orchestrator|security-audit|telemetry|<csv>`: Which skills to install (`all` default; comma-separated subsets such as `proofstack,security-audit` are also supported).
- `--preset <name>`: Model-tier preset from `src/presets.json` (`antigravity` default when `--target antigravity`; `default` otherwise).
- `--config <path>`: Project model config (`bibman.config.json`, see above).
- `--high-model <id>`, `--mid-model <id>`, `--low-model <id>`, `--readonly-model <id>`: Per-tier overrides. `midTier` falls back to `highTier` when a preset does not declare it.
- `--engine node|ts|rust`: Gate engine configured for Proofstack (`node` default; `ts` copies `engines/ts/gate.ts` into `proofstack/scripts/gate.ts`; `rust` calls `proofstack-gate` from the PATH, and only project layouts accept it).
- `--no-gitignore`: Skip appending `.proofstack/` to `<dest>/.gitignore`.
- `--dry-run`: Preview resolved tiers and target file paths without writing files.
- `--json`: Machine-readable JSON output.

---

## Built-In Model Presets

| Preset | `highTier` (`lawgiver`, `formal-auditor`, `security-auditor`) | `midTier` (`implementer`, `reviewer`) | `lowTier` (`worker-lite`) | `readOnly` (`explorer`, `verifier`, `security-scout`) |
| :--- | :--- | :--- | :--- | :--- |
| `default` | `inherit` | `sonnet` | `haiku` | `sonnet` |
| `antigravity` | `inherit` | = high | `flash` | `flash_lite` |
| `gemini-cli` | `gemini-2.5-pro` | = high | `gemini-2.5-flash` | `gemini-2.5-flash-lite` |
| `tiered-strict` | `opus` | `sonnet` | `haiku` | `sonnet` |
| `openai` | `gpt-4.1` | = high | `gpt-4.1-mini` | `gpt-4.1-mini` |
| `local-oss` | `qwen2.5-coder:32b` | = high | `qwen2.5-coder:7b` | `qwen2.5-coder:14b` |
| `open-weights` | `deepseek-r1:32b` | = high | `deepseek-coder-v2:16b` | `qwen2.5-coder:14b` |
| `abstract` | `high-tier` | = high | `low-tier` | `read-only` |

---

## Portable `.agents/roles.json` Manifest

When `--target open-skills` or `--target dual` is used, `build.mjs` writes `<dest>/.agents/roles.json` (`schemaVersion: "1.0"`):

```json
{
  "schemaVersion": "1.0",
  "preset": "local-oss",
  "tiers": {
    "highTier": "qwen2.5-coder:32b",
    "lowTier": "qwen2.5-coder:7b",
    "readOnly": "qwen2.5-coder:14b"
  },
  "skills": ["orchestrator", "proofstack"],
  "gateEngine": {
    "type": "ts",
    "command": "node .agents/skills/proofstack/scripts/gate.ts"
  },
  "roles": {
    "lawgiver": {
      "skill": "proofstack",
      "tier": "highTier",
      "model": "qwen2.5-coder:32b",
      "access": "law-write",
      "skillEntry": ".agents/skills/proofstack/SKILL.md"
    }
  }
}
```

## Manifest Validation (`validatePluginManifest`)

`build/build.mjs` also exports `validatePluginManifest(manifest)` (pure, side-effect-free validation returning `{ valid, errors }`), invoked automatically during `--target antigravity` packaging to verify `name`, `description`, `version` (SemVer 2.0.0), and optional `displayName`, `license`, `logo`, `author`, `homepage`, `repository`, and `suggestedPrompts` fields.

Agent files are rendered from `src/roles/*.md` with the table above (`renderRoleAgent`).

---

## Verification

```bash
node --test build/build.test.mjs
```
