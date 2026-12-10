# Installation & Provider Setup

Bibman Orchestrator keeps canonical `skills/` and `agents/` at the repository root following the open `agentskills.io` standard, plus native plugin manifests (`plugin.json` and `.claude-plugin/plugin.json`) and a zero-dependency portable installer (`adapters/install.mjs`).

---

## 1. Universal (`npx skills`) — Any Compatible Harness

Install into Claude Code, Cursor, Codex, Windsurf, Copilot, Gemini CLI, or `.agents/skills/` with a single command:

```bash
npx skills add habibjassir/bibman-orchestrator
```

---

## 2. Antigravity (Drop-In Plugin, No Terminal Needed)

1. Choose your release channel:
   - **Stable (`v0.2.0`, recommended):** [Release `v0.2.0`](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.2.0) · [Download `bibman-orchestrator-antigravity-plugin.zip`](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.2.0/bibman-orchestrator-antigravity-plugin.zip)
   - **Preview / Pre-release (`v0.3.0-rc.1`):** [Release `v0.3.0-rc.1`](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.3.0-rc.1) · [Download `bibman-orchestrator-antigravity-plugin.zip`](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.1/bibman-orchestrator-antigravity-plugin.zip)
   - Or browse all assets on [GitHub Releases](https://github.com/habibjassir/bibman-orchestrator/releases).
2. Extract it inside `~/.gemini/config/plugins/` (`plugin.json` sits directly at the archive root, so standard Windows "Extract All..." or macOS Finder creates `plugins/bibman-orchestrator-antigravity-plugin/plugin.json` cleanly in one level).
3. Open **Customizations → Installed** in Antigravity to verify it is enabled. The bundled zero-dependency Node.js gate engine (`skills/proofstack/scripts/gate.mjs`) runs immediately without extra dependencies.

---

## 3. Claude Code (Plugin or Project Copy)

The repository ships `.claude-plugin/plugin.json` at the root for native plugin loading, or you can install project-scoped files into `.claude/` using the portable installer:

```bash
node adapters/install.mjs install --dest /path/to/your-project --target claude --preset default
```

---

## 4. Portable Multi-Provider Installer (`adapters/install.mjs`)

Use [adapters/install.mjs](../adapters/install.mjs) to package skills, `.gitignore` rules (`.proofstack/`), model-tier presets, rewritten gate commands, and gate engine bindings (`node`, `ts`, `rust`) for any target layout:

```bash
# List all built-in model presets
node adapters/install.mjs list-presets --json

# Install dual layout (.claude/ + .agents/skills/) with OpenAI tiers and TypeScript gate engine
node adapters/install.mjs install --dest /path/to/your-project --target dual --preset openai --engine ts

# Generate a standalone Antigravity plugin bundle locally
node adapters/install.mjs install --dest ~/.gemini/config/plugins/bibman-orchestrator --target antigravity
```

### Supported Targets & Engines

| Flag | Values | Output |
| :--- | :--- | :--- |
| `--target` | `claude`, `open-skills`, `dual`, `antigravity` | `.claude/`, `.agents/skills/` + `.agents/roles.json`, both, or standalone plugin bundle |
| `--engine` | `node`, `ts`, `rust` | `skills/proofstack/scripts/gate.mjs`, `gate.ts`, or `proofstack-gate` |
| `--preset` | `default`, `antigravity`, `tiered-strict`, `openai`, `local-oss`, `open-weights`, `abstract` | Maps `highTier`, `lowTier`, and `readOnly` models across agents |

See [adapters/README.md](../adapters/README.md) and [harness-adapters.md](../skills/proofstack/references/harness-adapters.md) for full CLI flags, per-tier model overrides (`--high-model`, `--low-model`, `--readonly-model`), and `.agents/roles.json` schema details.
