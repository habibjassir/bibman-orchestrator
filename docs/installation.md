# Installation & Provider Setup

Bibman Orchestrator keeps a neutral source in `src/` and builds one bundle per harness with the zero-dependency `build/build.mjs`. The repository root is not an installable plugin: install a bundle built for your harness.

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
   - **Preview / Pre-release (`v0.3.0-rc.2`):** [Release `v0.3.0-rc.2`](https://github.com/habibjassir/bibman-orchestrator/releases/tag/v0.3.0-rc.2) · [Download `bibman-orchestrator-antigravity-0.3.0-rc.2.zip`](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.2/bibman-orchestrator-antigravity-0.3.0-rc.2.zip)
   - Or browse all assets on [GitHub Releases](https://github.com/habibjassir/bibman-orchestrator/releases). From `v0.3.0-rc.2` on, the asset is named `bibman-orchestrator-antigravity-<version>.zip`, next to the Claude Code and agents zips.
2. Extract it inside `~/.gemini/config/plugins/` (`plugin.json` sits directly at the archive root, so standard Windows "Extract All..." or macOS Finder creates `plugins/bibman-orchestrator-antigravity-plugin/plugin.json` cleanly in one level).
3. Open **Customizations → Installed** in Antigravity to verify it is enabled. The bundled zero-dependency Node.js gate engine (`skills/proofstack/scripts/gate.mjs`) runs immediately without extra dependencies.

---

## 3. Claude Code (Plugin or Project Copy)

From `v0.3.0-rc.2` on, download `bibman-orchestrator-claude-<version>.zip` ([v0.3.0-rc.2](https://github.com/habibjassir/bibman-orchestrator/releases/download/v0.3.0-rc.2/bibman-orchestrator-claude-0.3.0-rc.2.zip)) and either upload it in the Claude desktop app's plugin screen, or extract it and add it as a marketplace (it is its own marketplace, so it installs persistently). To build the same bundle from source:

```bash
node build/build.mjs bundle --target claude
# in Claude Code (use the extracted zip folder instead of ./dist/claude when installing a release):
/plugin marketplace add ./dist/claude
/plugin install bibman-orchestrator@bibman
```

For a one-session load, use `claude --plugin-dir dist/claude` instead.

Or install project-scoped files into `.claude/`:

```bash
node build/build.mjs install --dest /path/to/your-project --target claude --preset default
```

Do not load the Antigravity bundle in Claude Code: its agents declare Antigravity tool names, so Claude Code launches them without tools. Every bundle ships a zero-token doctor that reports this mismatch:

```bash
node <installed-bundle>/scripts/doctor.mjs
```

Statuses: `OK`, `OK_HARNESS_NOT_DETECTED`, `HARNESS_MISMATCH` (exit 1), or `INVALID_BUNDLE` (exit 1). Pass `--harness claude|antigravity|agents` when detection is not possible.

`--roles explorer,implementer,reviewer` also checks that those roles are installed and declare a model. `/orchestrator`, `/proofstack` and `/security-audit` run it before planning and stop when it fails, instead of running the work on built-in agents.

The Claude Code bundle also installs a `PreToolUse` hook (`hooks/hooks.json`). It acts only during an orchestration run, from that preflight until the coordinator runs `doctor.mjs --end-run`, and it stops after 12 hours at most. While a run is active, it blocks:
- agent types that are not the plugin's roles;
- coordinator edits outside `.bibman/`;
- `git` or `gh` typed by the coordinator.

Subagents are not blocked. The run is stored outside the project, in the plugin's data folder or the system temp folder. Add `.bibman/` to `.gitignore`, since runs write script inputs and subagent detail reports there.

---

## 4. Choosing the Model of Each Role

Any bundle or project install accepts `--config bibman.config.json` to set models per tier or per role (for example `reviewer` on a stronger model and `explorer` on a local one). See [build/README.md](../build/README.md#per-role-models-bibmanconfigjson) for the format and precedence.

```bash
node build/build.mjs bundle --target agents --config bibman.config.json
```

---

## 5. Portable Multi-Provider Installer (`build/build.mjs`)

Use [build/build.mjs](../build/build.mjs) to package skills, `.gitignore` rules (`.proofstack/`), model-tier presets, rewritten gate commands, and gate engine bindings (`node`, `ts`, `rust`) for any target layout:

```bash
# List all built-in model presets
node build/build.mjs list-presets --json

# Install dual layout (.claude/ + .agents/skills/) with OpenAI tiers and TypeScript gate engine
node build/build.mjs install --dest /path/to/your-project --target dual --preset openai --engine ts

# Generate a standalone Antigravity plugin bundle locally
node build/build.mjs install --dest ~/.gemini/config/plugins/bibman-orchestrator --target antigravity
```

### Supported Targets & Engines

| Flag | Values | Output |
| :--- | :--- | :--- |
| `--target` | `claude`, `open-skills`, `dual`, `antigravity` | `.claude/`, `.agents/skills/` + `.agents/roles.json`, both, or standalone plugin bundle |
| `--engine` | `node`, `ts`, `rust` | `skills/proofstack/scripts/gate.mjs`, `gate.ts`, or `proofstack-gate` |
| `--preset` | `default`, `antigravity`, `tiered-strict`, `openai`, `local-oss`, `open-weights`, `abstract` | Maps `highTier`, `lowTier`, and `readOnly` models across agents |

See [build/README.md](../build/README.md) and [harness-adapters.md](../src/skills/proofstack/references/harness-adapters.md) for full CLI flags, per-tier model overrides (`--high-model`, `--low-model`, `--readonly-model`), and `.agents/roles.json` schema details.
