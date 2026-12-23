---
name: telemetry
description: Zero-dependency multi-harness model visibility and token consumption analyzer. Distinguishes declared preset/role models from actual observed models in local transcripts (Antigravity, Claude Code, Codex, Gemini CLI) and separates real transcript token usage from progressive-disclosure offline skill/agent/gate token overhead.
argument-hint: "[models | tokens | report] [--transcript <path>]"
disable-model-invocation: false
---

# Telemetry — Model Visibility & Token Consumption

Inspect **which models are declared vs. actually executing** across High-Tier coordinators and subagents, and measure **how many tokens the harness consumes** (separating exact transcript counters from deterministic offline skill/reference/gate overhead) — locally and with zero external dependencies.

---

## Core Principles

1. **Declared vs. Observed Separation:** Never conflate static configuration (`.agents/roles.json`, `agents/*.md` frontmatter, or `src/roles.json` and `src/presets.json` in a source checkout) with actual runtime execution. When a harness does not expose a transcript or model field, report `UNVERIFIED_BY_HARNESS` instead of guessing.
2. **Real Tokens vs. Estimated Offline Overhead:** Keep observed session counters (`input`, `cache_read`, `cache_write`, `output`, `thinking`) strictly distinct from offline lexical estimates (`~tokens` + exact UTF-8 bytes across progressive-disclosure layers `L0`–`L4`). Mark derived percentages (`cacheHitRatePct`, `delegatedTokenSharePct`) explicitly as derived.
3. **Workspace-Scoped Privacy by Default:** `skills/telemetry/scripts/telemetry.mjs` reads **only** the target workspace and explicit `--transcript <path>` arguments by default, never scanning home directories unless `--discover-local` is explicitly passed, and automatically redacts user paths as `<HOME>/...`.

---

## Workflow

### 1. Run Zero-Token Deterministic CLI First

Execute `skills/telemetry/scripts/telemetry.mjs` directly via shell before summarizing:

- **Combined Model & Token Report (default for `/telemetry`):**
  ```bash
  node skills/telemetry/scripts/telemetry.mjs report --json
  ```
- **With an Explicit Session Transcript (when known in the current harness, e.g., Antigravity `transcript.jsonl` or Claude Code session `.jsonl`):**
  ```bash
  node skills/telemetry/scripts/telemetry.mjs report --transcript "<path-to-transcript>" --json
  ```
- **Opt-In Local Session Discovery (only if requested by the operator):**
  ```bash
  node skills/telemetry/scripts/telemetry.mjs report --discover-local --json
  ```
- **Focused Subcommands:**
  ```bash
  node skills/telemetry/scripts/telemetry.mjs models [--preset <name>] [--transcript <path>] [--json]
  node skills/telemetry/scripts/telemetry.mjs tokens [--context-window 200000] [--transcript <path>] [--plugin-dir <path>] [--json]
  ```
- **Plugin installed outside the workspace:** pass `--plugin-dir <path>` (repeatable) so Layer A measures the installed skills and agents, and the declared models come from the plugin's `roles.json` when the workspace has no `.agents/roles.json`. Without it, Layer A reports `NOT_MEASURED` instead of zeros.

### 2. Present the Structured Telemetry Summary

Format the output into two clear sections without leaking unredacted `<HOME>` workstation paths:

1. **Model Execution Matrix:**
   - **High-Tier Coordinator:** Declared model (`inherit` or explicit ID), observed model(s) from transcript, and reconciliation status (`MATCH`, `INHERITED_RESOLVED`, `OVERRIDE_OR_DRIFT`, or `UNVERIFIED_BY_HARNESS`).
   - **Subagents:** Per-role declared tier/model (with `modelSource`: `run:invocation`, `run:project` or `run:bundle` from the table the doctor preflight writes to `.bibman/models.resolved.json`, which wins over the static sources so a model chosen for the run is not reported as drift; `role`, `tier`, or `preset` from a `.agents/roles.json` built with `bibman.config.json`; `agent-file` or `unknown` otherwise) vs. observed subagent runs (resolving child transcripts automatically for Antigravity `invoke_subagent` and Claude Code `subagents/*.jsonl`). Claude Code runs are paired with their launch by identity (`agent-<id>.meta.json` `toolUseId`, or the launch result's `agentId`), never by order. Launches that errored or left no transcript are listed apart as failed launches with 0 tokens.
   - **Cost per run (estimate):** for the coordinator and each subagent, report `new` tokens (input + cache writes + output + thinking, each token counted once) and `est`, the estimated cost from the price table in `pricing.json` next to `scripts/` (API list prices, dated by `asOf`). Always label it as an estimate. A model missing from the table, or a run whose largest prompt exceeds the price's `maxPromptTokens`, is `UNPRICED`, never guessed, and makes the session total `UNPRICED` too. For the coordinator, also report `baseline_context` (the context of the first step that has one, mostly the harness's own prompt) and `overhead` (peak context minus that baseline).
   - **Budget verdict (separate from the model status):** `budgetStatus` is `WITHIN_BUDGET`, `OVER_BUDGET` (with each breached metric, its limit and the observed value), `NO_BUDGET`, `UNPRICED` (a cost budget is set but a model has no price), or `UNVERIFIED_BY_HARNESS`. Budgets come from `coordinatorBudget` and `roles.<name>.budget` in `src/roles.json` (copied into `.agents/roles.json` on install, which may override them). The defaults are calibrated from measured runs and listed in the repository's `docs/budgets.md`. Keys: `maxSteps`, `maxNewTokens`, `maxEstimatedCostUsd`, and, for the coordinator only, `maxOverheadAboveBaselineTokens`. The schema v1 keys `maxTotalTokens` and `maxAvgContextTokens` are deprecated: their breaches are printed as warnings and never decide the verdict. Invalid budget values are a configuration error (exit `2`), never ignored.
2. **Token Consumption Breakdown:**
   - **Layer A — Offline Progressive Overhead (Estimated):**
     - `L0` Catalog frontmatter (`name` + `description`, always active per turn)
     - `L1` `SKILL.md` bodies (loaded only when a skill activates)
     - `L2` `references/` & `playbooks/` (loaded on demand)
     - `L3` `agents/*.md` prompts (loaded inside isolated subagent windows)
     - `L4` `.proofstack/*.json` receipts & manifests
     - Excluded zero-token deterministic scripts (`scripts/*.mjs` byte size)
   - **Layer B — Observed Session Tokens (Exact from Transcript, when available):**
     - High-Tier Coordinator vs. Subagents (`input`, `cache_read`, `cache_write`, `output`, `thinking`, `total`) plus derived `cacheHitRatePct` and `delegatedTokenSharePct`.
     - **New tokens** (`input` + `cache_write` + `output` + `thinking`) next to the raw total: cache re-reads dominate the raw total, while new tokens are what each step actually adds. Harness-generated `<synthetic>` messages are not counted as a model or as steps.
3. **Workflow Signals (derived from transcripts; ADR 003 in the repository's `docs/decisiones/`):**
   - **Steps and new tokens per activity**, for the coordinator and each subagent. Each step counts once, under the first activity it touched in this order: `delegation`, `edit`, `git` (git and `gh`), `command`, `engine` (zero-token scripts only), `read`, `bookkeeping` (task lists, skill loading), `other`, `answer` (no tool). Only harnesses that record tool calls per step (Claude Code, Antigravity) have this breakdown.
   - **Scope warnings**, only when `/orchestrator`, `/proofstack` or `/security-audit` ran. They count tool calls, not steps, so a command run in the same step as a launch still counts:
     - `COORDINATOR_EDITS`, `COORDINATOR_GIT` and `COORDINATOR_COMMANDS` (one filtered check per wave is allowed);
     - `UNDECLARED_AGENT_TYPE`, once per agent type, for subagents such as `general-purpose` that are not a declared role and inherit the coordinator's model;
     - `COORDINATOR_READS`, for coordinator reads of project files. Reads of the plugin's own files and of `.bibman/` are not counted;
     - `BLOCKED_BY_HOOK`, for coordinator calls a `PreToolUse` hook denied, such as the run guard. They were attempted but never executed, so they are not counted as edits or commands. A denied launch is listed as a failed launch with reason `blocked-by-hook`.
   - **Zero-token engines:** every run of `doctor.mjs`, `ship.mjs`, `gate.mjs`, `audit-scan.mjs`, `facts.mjs` and `telemetry.mjs`, with its subcommand, who ran it and its exit status.
     - Only a command segment that runs `node` on the script counts, including through a shell variable such as `S=".../ship.mjs"; node "$S" commit`. A path mentioned in `git diff` or a test list does not count.
     - A subcommand is shown only when the script accepts it.
     - The exit status belongs to the whole command, so it is `unknown` when the command ran more than that one script. A call the skill was expected to make and did not is printed as `MISSING` (all three: `doctor.mjs`; `/security-audit`: `audit-scan.mjs preflight`; `/proofstack`: `gate.mjs verify` and `check-receipt`).
   - **Quality signals, not a score:**
     - each review's verdict and findings by severity, read from the subagent's final report (`[High]` tags, or bullets that open with the severity, in English or Spanish);
     - the launch timeline (`work`, `fix`, `review` with its verdict);
     - fix rounds (reviews that asked for changes and were followed by fixes);
     - the first attempt of `gate.mjs verify`.

     A launch counts as a fix only when its description says so (`fix`, `remediation`). Acceptance commands are `NOT_MEASURED`: plans declare them, but the transcript does not link a command to its criterion.
   - Labels from transcripts are printed without control characters, so a transcript cannot forge report lines. `--json` carries the full detail.

---

## Reference Map

- Supported transcript formats, reconciliation statuses, and progressive-disclosure layers: [references/transcript-schemas.md](references/transcript-schemas.md)
