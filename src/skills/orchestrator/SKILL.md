---
name: orchestrator
description: Multi-agent task orchestrator for complex, multi-file, or cross-cutting software engineering tasks. Coordinates parallel read-only exploration, dependency-ordered wave planning with a mandatory approval gate, isolated subagent implementation, and independent verification and code review. Use when a task spans multiple modules, requires parallel workstreams, or benefits from structured decomposition and independent review.
argument-hint: "<goal, feature, refactor, or issue description> [--approved]"
disable-model-invocation: false
---

# Orchestrator

Coordinate complex software engineering tasks by delegating focused exploration, implementation, verification, and review to specialized subagents while keeping the primary session lean for architecture, contracts, wave scheduling, and synthesis.

## Core Principles

1. **Thin Orchestrator:** Keep the main context clean. Delegate broad codebase reading to `explorer` agents, scoped code edits to `implementer` agents, and diff inspection to `reviewer`. Never dump raw files or bulky logs into the main thread when a structured brief suffices: every coordinator step re-reads the whole accumulated context, so each bulky paste is paid again on every later step.
2. **Triage Before Orchestrating:** Skip multi-agent overhead for trivial 1–2 file fixes with obvious scope; handle those directly. Activate the full workflow when a task spans multiple modules, layers, or independent workstreams, or carries non-trivial integration risk.
3. **Strict Disjoint File Ownership:** Within any parallel execution wave, no two `implementer` agents may own or edit the same file. Isolate shared hotspots (barrels, route registries, schemas, manifests, lockfiles) into a pre-wave setup step or a post-wave integration step.
4. **Mandatory Approval Gate:** Never write code, edit files, or launch `implementer` agents before presenting the structured plan and receiving explicit user approval. The only exception is explicit pre-approval: the invocation contains `--approved` or a line starting with `Approved plan:`. Never infer approval from an imperative brief, urgency, "use the workflow as prescribed", or the absence of a human (a session started by another session, CI). If you cannot stop and wait, end with the plan and the approval question; do not proceed.
5. **Independent Verification:** Never treat an `implementer` self-report as final proof. Always verify the integrated state independently (deterministic checks plus a `reviewer`) before declaring completion.
6. **Token Economy Without Quality Loss:** Parallelism saves wall-clock time, not tokens: every subagent pays a fixed startup cost (system prompt, tools, brief, initial reads). Spend agents only where isolation or independence buys quality.
   - **Deterministic work runs as commands, not agents.** Build, typecheck, lint, and tests are run by the coordinator directly (see Phase 4), with output filtered to a summary.
   - **Right-size models per role.** `implementer` and `reviewer` run on the mid tier by default; escalate a single launch to the high tier (Agent `model` override) when it touches security-sensitive code (auth, crypto, permissions, untrusted input parsing, protocol state machines) or carries non-trivial design risk. High-tier roles (`lawgiver`, `formal-auditor`, `security-auditor`) never downgrade.
   - **Compact handoffs.** Subagent reports are structured and short; the coordinator reads `git diff --stat` and targeted hunks instead of re-reading whole files.
   - **Coordinator step economy.** Each coordinator step re-reads the whole session context, which starts at the harness's own prompt (often 75k+ tokens), so coordinator steps are the main cost. Batch independent tool calls into one message, launch every subagent of a wave in one message, wait for subagent notifications instead of polling, and read only the line ranges you need.

## Subagent Roster

| Role | Custom Agent | Fallback Built-in Type | Responsibility | Access |
| :--- | :--- | :--- | :--- | :--- |
| Investigator | `explorer` | `Explore` | Map architecture, callers, conventions, tests, and risks for one slice | Read-only |
| Implementer | `implementer` | `general-purpose` | Implement one atomic Work Unit within strict Owned Files and contracts | Read/Write + local checks |
| Reviewer | `reviewer` | `general-purpose` (read-only prompt) | Audit diffs against plan, contracts, edge cases, security, and scope | Read-only + read-only git |
| Verifier (optional) | `verifier` | `general-purpose` (no edits prompt) | Only when checks need multi-step environment setup or produce output too large to filter; otherwise the coordinator runs the checks itself | Read-only + Bash checks |

If custom `agents/` definitions are not installed in the target workspace, map each role to the fallback built-in `Agent` subagent type and apply the fallback rules in [references/coordination-patterns.md](references/coordination-patterns.md).

---

## Workflow

### Phase 1 — Intake & Parallel Exploration (Read-Only)

1. **Clarify the Goal:** Extract acceptance criteria, constraints, and non-goals from `$ARGUMENTS` and conversation context. If critical requirements are missing, ask concise clarifying questions immediately.
2. **Partition the Investigation:** Identify 1–3 orthogonal exploration slices (for example: entry points/API, core domain/state, tests/tooling). Skip explorers entirely when the relevant files are already known or a few targeted `Grep`/ranged `Read` calls answer the questions; one explorer per slice that would otherwise need more than ~5 file reads.
3. **Launch Parallel Explorers:** Spawn `explorer` agents concurrently using the Explorer Brief template in [references/delegation-templates.md](references/delegation-templates.md). Pass each a bounded slice, concrete questions, and a compact return format with `path:line` citations.
4. **Synthesize Context Brief:** Merge explorer outputs into a short Context Brief covering relevant entry points, conventions, test commands, and constraints. Resolve any architectural ambiguities with the user before designing the plan.

### Phase 2 — Decomposition & Plan (MANDATORY APPROVAL GATE)

1. **Define Interface Contracts:** Freeze shared types, function signatures, API payloads, file paths, or schema shapes up front so parallel implementers build against exact contracts rather than assumptions.
2. **Decompose into Waves:** Break work into atomic Work Units grouped into dependency-ordered Waves:
   - Every Work Unit specifies: `ID`, `Objective`, `Owned Files` (writable), `Reference Files` (read-only), `Interface Contracts`, `Depends On`, and `Local Verification Command`.
   - Enforce disjoint `Owned Files` within every wave.
   - **Size Work Units for cost:** merge units that touch the same module or would each change fewer than ~150 lines into one unit; run at most 3 `implementer` agents per wave; do small shared-file wiring yourself instead of spawning an agent for it.
3. **Choose Isolation Mode:**
   - Use **shared working tree** when file ownership is cleanly disjoint across 2–4 workstreams.
   - Use **`isolation: "worktree"`** on `Agent` calls when changes are broad, risky, touch overlapping build/test state, or run speculative refactors (see [references/coordination-patterns.md](references/coordination-patterns.md)).
4. **Present the Plan & STOP:** Output the plan using the Approval Gate Plan template in [references/delegation-templates.md](references/delegation-templates.md). Explicitly ask for approval to proceed. **Do not modify files or spawn `implementer` agents until the user approves.**
   - **Pre-approved runs** (`--approved` or `Approved plan:` in the invocation, Core Principle 4): print the plan anyway, state in one line that the run proceeds under explicit pre-approval and which marker was given, then continue to Phase 3.

### Phase 3 — Wave Execution & Integration

Execute one wave at a time in dependency order:

1. **Launch Wave N:** Spawn all Work Units in Wave N concurrently. Give each `implementer` a completely self-contained brief (Work Unit ID, Objective, Owned Files, Reference Files with the relevant line ranges, exact Interface Contracts, constraints, and Local Verification Command) using [references/delegation-templates.md](references/delegation-templates.md). Subagents do not see prior chat history unless you include it; a precise brief is cheaper than letting the agent rediscover context.
2. **Enforce Wave Boundary:** Wait for all agents in Wave N to report back before starting Wave N+1.
3. **Integrate & Smoke Check:**
   - Verify each report lists only its `Owned Files` and satisfies the Interface Contracts.
   - If `isolation: "worktree"` was used, inspect each branch diff, merge in deterministic order, resolve any integration hotspots, and clean up temporary worktrees.
   - Perform any planned shared-file wiring (barrel exports, route tables, registries).
   - Run wave-boundary smoke checks (e.g., typecheck or targeted tests) before unlocking Wave N+1.
   - Keep only a 3–5 line wave summary in the main thread; if the harness supports it, compact the conversation between waves.
4. **Failure & Re-Plan Rules:**
   - On a localized failure or lint/test error inside an agent's owned scope, issue at most **2** targeted retries with exact error context.
   - **Stop and re-plan with the user** if a second retry fails, an `implementer` discovers an unowned file must change, or an Interface Contract must be altered mid-execution.

### Phase 4 — Independent Verification & Review

1. **Run Deterministic Checks Directly:** After the final wave integrates, run the project's verification commands yourself (a single aggregate command such as `npm run verify` when one exists), filtering output to exit codes, counts, and failing lines (for example `<cmd> 2>&1 | tail -40`). Record exact commands and exit codes for the final report. Delegate to `verifier` only under the conditions in the roster.
2. **Launch the Reviewer:** In parallel with the checks, spawn one `reviewer` using [references/delegation-templates.md](references/delegation-templates.md) and the rubric in [references/verification-checklist.md](references/verification-checklist.md). Escalate it to the high tier when the diff touches security-sensitive code (Core Principle 6).
3. **Triage Findings:**
   - **Blocker (`FAIL` or `Critical`/`High` findings):** Run one targeted remediation wave with scoped `implementer` briefs (fold all blockers into as few units as ownership allows), re-run the deterministic checks, and run a **delta review** (`MODE: DELTA`: only the remediation diff plus the prior findings) instead of a full re-review. If blockers remain after this cycle, stop and escalate to the user with diagnostics and options instead of looping.
   - **Non-blocking (`Medium`/`Low` findings):** Fix quickly only if strictly within scope and safe (then re-verify), or document as explicit follow-ups.
4. **Report Final Outcome:** Present the Final Orchestration Report with exact commands run, observed results, file changes by wave, review disposition, and any residual risks or untested paths. Never claim a check passed unless it was observed passing (by you or `verifier`) after the final edit. Run `/telemetry` only when the user asks for consumption data. Token figures appear only quoted from a `/telemetry` run or labeled "harness-reported, partial" (the counts a subagent launch returns are not its total); never present them as totals.

---

## Optional Composition: Law-Guided Waves (`/proofstack`)

When delegating wave implementation to lower-quota models or enforcing immutable pre-wave invariants, compose `/orchestrator` with `/proofstack`:
- **Phase 2 (Freeze Contracts as `LAWS`):** Have `lawgiver` author immutable `lawFiles` (frozen contracts, property/regression tests) and run `node skills/proofstack/scripts/gate.mjs init-laws --from-spec <spec.json>` per Work Unit before Wave 1 begins.
- **Phase 3 (Law-Bounded Waves):** Run `worker-lite` subagents inside each wave's disjoint `Owned Files`, requiring `gate.mjs verify --laws <lawsPath>` (`ALL_LAWS_HOLD`, max 3 attempts) before unlocking the next wave.
- **Phase 4 (Receipt + Formal Audit):** Include `formal-auditor` (`gate.mjs check-receipt`) alongside the deterministic checks and `reviewer` to confirm cryptographic receipt freshness and check for vacuous proofs.

---

## Reference Map

- Prompt briefs, plan format, and report schemas: [references/delegation-templates.md](references/delegation-templates.md)
- Sizing matrix, disjoint ownership, worktree merges, fallbacks, and recovery: [references/coordination-patterns.md](references/coordination-patterns.md)
- Phase-gate checklists, severity rubric, and evidence integrity rules: [references/verification-checklist.md](references/verification-checklist.md)
