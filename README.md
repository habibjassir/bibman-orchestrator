<p align="center">
  <a>
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
      <img alt="Bibman Orchestrator — Claude Code Multi-Agent Skill" src="assets/banner-light.svg" width="100%" />
    </picture>
  </a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Claude_Code-Skill-B8924A?style=for-the-badge&labelColor=1A2538" alt="Claude Code Skill" />
  <img src="https://img.shields.io/badge/Subagents-4_Specialized-5E6D61?style=for-the-badge&labelColor=1A2538" alt="4 Specialized Subagents" />
  <img src="https://img.shields.io/badge/Workflow-4--Phase_Waves-B57852?style=for-the-badge&labelColor=1A2538" alt="4-Phase Waves Workflow" />
  <img src="https://img.shields.io/badge/Safety-Plan_Approval_Gate-3B5B8A?style=for-the-badge&labelColor=1A2538" alt="Plan Approval Gate" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-2E6F5E?style=for-the-badge&labelColor=1A2538" alt="MIT License" /></a>
</p>

A drop-in multi-agent orchestration skill and subagent pack for **Claude Code**. It turns complex, multi-file engineering tasks into a structured, dependency-ordered workflow with strict file ownership, a mandatory plan approval gate, optional Git worktree isolation, and independent verification and code review.

---

## Workflow Architecture

```text
User Request
   │
   ▼
[Phase 1: Explore (Read-Only)]
   ├── Parallel `explorer` subagents map orthogonal slices
   └── Synthesize Context Brief + clarify ambiguities
   │
   ▼
[Phase 2: Plan & Approval Gate]
   ├── Freeze Interface Contracts across modules
   ├── Partition Work Units into dependency-ordered Waves
   │   (disjoint Owned Files per wave; shared vs `isolation: "worktree"`)
   └── STOP → Present Plan & wait for explicit User Approval
   │
   ▼
[Phase 3: Wave Execution & Integration]
   ├── Launch Wave N `implementer` agents in parallel
   ├── Reconcile worktrees (if used) & wire shared integration hotspots
   └── Run wave-boundary smoke check → unlock Wave N+1
   │
   ▼
[Phase 4: Independent Verify & Review]
   ├── `verifier` runs build / typecheck / lint / tests (read-only)
   ├── `reviewer` audits git diff against contracts & rubric (read-only)
   └── Remediate Critical/High blockers (max 2 cycles) → Final Report
```

---

## Directory Layout

```text
.claude/
├── agents/
│   ├── explorer.md        # Read-only codebase investigator (sonnet)
│   ├── implementer.md     # Scoped Work Unit implementer (inherit)
│   ├── reviewer.md        # Read-only diff & contract auditor (inherit)
│   └── verifier.md        # Read-only check & test runner (sonnet)
└── skills/
    └── orchestrator/
        ├── SKILL.md       # Main orchestration workflow & rules
        └── references/
            ├── coordination-patterns.md   # Sizing, ownership, worktrees, fallbacks
            ├── delegation-templates.md    # Self-contained briefs & output schemas
            └── verification-checklist.md  # Phase gates & severity rubric
```

---

## Installation

### Option A: Project-Level (Recommended for Teams)

Copy the `.claude/` directory into the root of your target repository:

```bash
cp -r .claude /path/to/your-project/
```

Commit `.claude/` to version control so every collaborator gets the `/orchestrator` skill and subagent definitions automatically.

### Option B: Global User-Level (All Projects)

Copy the skill and agents into your user `~/.claude/` directory:

```bash
mkdir -p ~/.claude/skills ~/.claude/agents
cp -r .claude/skills/orchestrator ~/.claude/skills/
cp .claude/agents/*.md ~/.claude/agents/
```

> **Note:** Even if you only install `.claude/skills/orchestrator/` without `.claude/agents/`, the skill includes fallback mappings to Claude Code's built-in `Explore` and `general-purpose` subagents.

---

## Usage

Invoke the skill explicitly with `/orchestrator`:

```text
/orchestrator Add multi-tenant rate limiting across API middleware, Redis store, config schema, and integration tests
```

Or describe a multi-module task naturally; Claude Code matches the `orchestrator` skill description automatically when a task benefits from parallel exploration, wave decomposition, and independent verification.

During **Phase 2**, the orchestrator stops and presents the **Orchestration Plan** (frozen contracts, wave breakdown, file ownership table, and verification commands). Reply with approval or adjustments to begin **Wave 1**.

---

## Customization

All agent definitions live in `.claude/agents/` and can be tuned per project:

- **Models (`model`):** `explorer` and `verifier` default to `sonnet` for fast, economical read-only execution; `implementer` and `reviewer` use `inherit` to match your active session model. Adjust either field to `opus`, `sonnet`, or `haiku`.
- **Default Worktree Isolation:** To force every `implementer` into an isolated Git worktree by default instead of deciding per wave, add `isolation: worktree` to the frontmatter of `.claude/agents/implementer.md`.
- **Turn Budgets (`maxTurns`):** Increase `maxTurns` (currently `20` for read-only agents and `35` for `implementer`) for exceptionally large monorepos or heavy test suites.
- **Project Commands:** Add repo-specific build, lint, and test commands directly to your project `CLAUDE.md` so Phase 1 explorers and Phase 4 verifiers pick them up immediately.

---

## License

Released under the [MIT License](LICENSE).
