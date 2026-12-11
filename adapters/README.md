# Multi-Provider Presets & Portable Installer

Package `/orchestrator` and `/proofstack` into any repository or plugin bundle using `.claude/`, portable `.agents/skills/` (Open Agent Skills), `dual`, or standalone `antigravity` plugin layouts — with customizable model-provider presets, automatic gate command rewriting, and gate engine selection (`node`, `ts`, `rust`).

---

## Commands

### List Built-In Presets

```bash
node adapters/install.mjs list-presets --json
```

### Install Into a Target Project

```bash
# Default .claude/ layout with repository defaults
node adapters/install.mjs install --dest /path/to/project --target claude --preset default

# Portable .agents/skills/ layout using OpenAI tiers and native TypeScript gate engine
node adapters/install.mjs install --dest /path/to/project --target open-skills --preset openai --engine ts

# Dual layout with local open-weights models
node adapters/install.mjs install --dest /path/to/project --target dual --preset local-oss

# Override individual tiers on top of any preset
node adapters/install.mjs install --dest /path/to/project --target dual --preset default --low-model fast-model-id --engine rust

# Build standalone Antigravity drop-in plugin bundle
node adapters/install.mjs install --dest ~/.gemini/config/plugins/bibman-orchestrator --target antigravity --preset antigravity --engine node
```

### Flags

- `--dest <path>`: Target project root or plugin output directory (required).
- `--target claude|open-skills|dual|antigravity`: Output layout (`claude` default).
- `--skills all|proofstack|orchestrator|security-audit|telemetry|<csv>`: Which skills to install (`all` default; comma-separated subsets such as `proofstack,security-audit` are also supported).
- `--preset <name>`: Model-tier preset from `adapters/presets.json` (`antigravity` default when `--target antigravity`; `default` otherwise).
- `--high-model <id>`, `--mid-model <id>`, `--low-model <id>`, `--readonly-model <id>`: Per-tier overrides. `midTier` falls back to `highTier` when a preset does not declare it.
- `--engine node|ts|rust`: Gate engine configured for Proofstack (`node` default; `ts` copies `engines/ts/gate.ts` into `proofstack/scripts/gate.ts`).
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

When `--target open-skills` or `--target dual` is used, `install.mjs` writes `<dest>/.agents/roles.json` (`schemaVersion: "1.0"`):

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

`adapters/install.mjs` also exports `validatePluginManifest(manifest)` (pure, side-effect-free validation returning `{ valid, errors }`), invoked automatically during `--target antigravity` packaging to verify `name`, `description`, `version` (SemVer 2.0.0), and optional `displayName`, `license`, `logo`, `author`, `homepage`, `repository`, and `suggestedPrompts` fields.

When packaging `--target antigravity`, `install.mjs` also translates `agents/*.md` YAML frontmatter tool names from Claude Code identifiers (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`, `disallowedTools`, `maxTurns`) into Antigravity's native subagent tool names (`read_file`, `write_file`, `edit_file`, `run_command`) with `mainAgent: false` and `subagent: true`.

---

## Verification

```bash
node --test adapters/install.test.mjs
```
