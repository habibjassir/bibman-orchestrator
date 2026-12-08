# Harness & Model-Provider Adapters

Proofstack's core (`SKILL.md`, `playbooks/`, `protocol-v1.md`, and `gate.mjs`) is harness-agnostic. Use this mapping to run the same `LAWS` -> `PROOF` -> `AUDIT` pipeline across different coding harnesses and model tiers.

---

## 1. Abstract Tier Mapping

| Proofstack Role | Abstract Tier | Recommended Capability Profile |
| :--- | :--- | :--- |
| `lawgiver` | `High-Tier` | Strongest reasoning/architecture model available (used briefly in Phase 1) |
| `worker-lite` | `Low-Tier` | Fast, economical coding model (executes bounded 3-cycle deterministic loop) |
| `formal-auditor` | `High-Tier` (`Read-Only`) | Strongest reasoning model with file writes disabled (runs brief audit in Phase 3) |

---

## 2. Claude Code (`.claude/`)

Claude Code adapters live in `.claude/agents/`:
- `.claude/agents/lawgiver.md` (`model: inherit`, full tools, restricted by prompt to `lawFiles` + `.proofstack/`)
- `.claude/agents/worker-lite.md` (`model: haiku`, full tools, restricted by prompt to `ownedFiles` + `gate.mjs verify`)
- `.claude/agents/formal-auditor.md` (`model: inherit`, `disallowedTools: [Write, Edit, NotebookEdit]`)

For Arena mode (`playbooks/arena.md`), launch two `worker-lite` subagents with `isolation: "worktree"`.

---

## 3. Open Agent Skills Runners (`.agents/skills/` and Compatible Harnesses)

All Open Agent Skills runners read `SKILL.md`, `playbooks/*.md`, `references/*.md`, and invoke `node .claude/skills/proofstack/scripts/gate.mjs` via shell.

### With Subagents Supporting Per-Agent Model Selection
1. Copy or symlink `proofstack/` into the harness skills directory (for example `.agents/skills/proofstack/` or `.claude/skills/proofstack/`).
2. Configure three subagent profiles mapping `lawgiver` -> High-Tier model, `worker-lite` -> Low-Tier/fast model, `formal-auditor` -> High-Tier read-only model.
3. For Arena mode, spawn competing `worker-lite` agents in `branch` / `share` / `worktree` isolated workspaces.

### Standalone / Single-Thread Fallback (No Subagents or Fixed Model)
If the harness runs in a single thread without isolated subagents:
1. **Phase 1 (High-Tier or primary model):** Author `lawFiles`, run `gate.mjs init-laws`, and write the Low-Inference Work Packet to `.proofstack/<taskId>.packet.md` (optional).
2. **Phase 2 (Switch model to Low-Tier if supported, or execute strictly as Worker-Lite):** Edit only `ownedFiles` and iterate via `gate.mjs verify` (max 3 cycles).
3. **Phase 3 (Switch back to High-Tier):** Run `gate.mjs check-receipt`, inspect `git diff HEAD`, and complete the Formal Audit checklist before declaring done.

---

## 4. Swapping the Gate Engine

Every harness invokes the exact same CLI contract (`init-laws`, `verify`, `check-receipt`, `profiles`):
- **Default (Node.js 18+, zero deps):** `node .claude/skills/proofstack/scripts/gate.mjs`
- **TypeScript engine (when installed):** `node engines/ts/gate.ts` (or `bun` / `deno`)
- **Rust CLI engine (when installed):** `proofstack-gate`

---

## 5. Automated Packaging & Provider Presets

Use `adapters/install.mjs` and `adapters/presets.json` to install `.claude/`, portable `.agents/skills/`, or dual layouts with provider-specific model tiers:

```bash
node adapters/install.mjs list-presets --json
node adapters/install.mjs install --dest /path/to/project --target open-skills --preset openai --engine ts
```

See `adapters/README.md` for all flags and `.agents/roles.json` schema details.
