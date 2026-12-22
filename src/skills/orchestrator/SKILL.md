---
name: orchestrator
description: Multi-agent task orchestrator for complex, multi-file, or cross-cutting software engineering tasks. Coordinates parallel read-only exploration, dependency-ordered wave planning with a mandatory approval gate, isolated subagent implementation, and independent verification and code review. Use when a task spans multiple modules, requires parallel workstreams, or benefits from structured decomposition and independent review.
argument-hint: "<goal, feature, refactor, or issue description> [--approved]"
disable-model-invocation: false
---

# Orchestrator

Coordinate complex software engineering tasks by delegating focused exploration, implementation, verification, and review to specialized subagents while keeping the primary session lean for architecture, contracts, wave scheduling, and synthesis.

## Core Principles

1. **Coordinator Scope — Plan, Instruct, Decide:** You plan, write the briefs, launch subagents, read their reports, decide, and ask the user. You run directly only:
   - the zero-token scripts (`doctor.mjs`, `ship.mjs`, `repo-map.mjs`, `gate.mjs`, `audit-scan.mjs`, `facts.mjs`, `telemetry.mjs`);
   - at most **one** aggregate verification command per wave, filtered to exit codes, counts, and failing lines.

   Commits, pushes, pull requests and worktree merges go through `ship.mjs` (see Shipping). Everything else goes to a subagent: reading source beyond what reports and briefs give you, edits, shared-file wiring, conflict resolution, fixes, and docs. Never run `git` or `gh` yourself. Never dump raw files or bulky logs into the main thread: every coordinator step re-reads the whole accumulated context, so each bulky paste is paid again on every later step.
2. **Triage Before Orchestrating:** Skip the workflow for trivial 1–2 file fixes with obvious scope and handle those directly, without starting Phase 0. Activate the full workflow when a task spans multiple modules, layers, or independent workstreams, or carries non-trivial integration risk. Once Phase 0 starts, Core Principle 1 applies until the final report.
3. **Strict Disjoint File Ownership:** Within any parallel execution wave, no two `implementer` agents may own or edit the same file. Isolate shared hotspots (barrels, route registries, schemas, manifests, lockfiles) into a pre-wave setup step or a post-wave integration step.
4. **Mandatory Approval Gate:** Never write code, edit files, or launch `implementer` agents before presenting the structured plan and receiving explicit user approval. The only exception is explicit pre-approval: the invocation contains `--approved` or a line starting with `Approved plan:`. Never infer approval from an imperative brief, urgency, "use the workflow as prescribed", or the absence of a human (a session started by another session, CI). If you cannot stop and wait, end with the plan and the approval question; do not proceed.
5. **Verification Is a Verdict Over Evidence:** Never treat an `implementer` self-report as final proof, and never open diffs or source files to verify. The plan states each acceptance criterion as a command with its expected result. You decide from three inputs:
   - the results of those commands (your one aggregate check, or the gate);
   - the `reviewer` verdict;
   - the subagent reports.

   If the evidence is not enough to decide, ask the `reviewer` a precise question instead of reading the code yourself.
6. **Token Economy Without Quality Loss:** Parallelism saves wall-clock time, not tokens: every subagent pays a fixed startup cost (system prompt, tools, brief, initial reads). Spend agents only where isolation or independence buys quality.
   - **Deterministic work runs as commands, not agents.** Build, typecheck, lint, and tests run as the one filtered aggregate check per wave (Core Principle 1), not as a `verifier` launch, unless the roster's conditions apply.
   - **Right-size models per role.** `implementer` and `reviewer` run on the mid tier by default; escalate a single launch to the high tier (the harness's per-launch model override, see the harness notes) when it touches security-sensitive code (auth, crypto, permissions, untrusted input parsing, protocol state machines) or carries non-trivial design risk. High-tier roles (`lawgiver`, `formal-auditor`, `security-auditor`) never downgrade.
   - **Compact handoffs.** Every subagent report is at most **~40 lines**. Details (full findings, logs, diffs) go to `.bibman/reports/<unit-id>.md`, which the report names. Read that file only when a decision needs it. `.bibman/` never goes into a commit.
   - **Coordinator step economy.** Each coordinator step re-reads the whole session context, which starts at the harness's own prompt (often 75k+ tokens), so coordinator steps are the main cost. Batch independent tool calls into one message, launch every subagent of a wave in one message, wait for subagent notifications instead of polling, and read only the line ranges you need.
7. **Preflight and No Silent Fallback:** Run the doctor preflight (Phase 0) before any planning.
   - **If a role fails to launch** at any point (no tools, unknown agent type, launch error, or a launch that leaves no run), **stop the run**. Report:
     - the role;
     - the exact error;
     - the likely cause, such as a bundle built for another harness, a plugin installed after this session started, or a missing agent file;
     - the fix.

     Then ask whether to run again.
   - **Never relaunch the work on `general-purpose`, another agent type, or another model on your own:** it silently moves every subagent to the coordinator's model.

## Subagent Roster

| Role | Agent | Responsibility | Access |
| :--- | :--- | :--- | :--- |
| Investigator | `explorer` | Map architecture, callers, conventions, tests, and risks for one slice | Read-only |
| Implementer | `implementer` | Implement one atomic Work Unit within strict Owned Files and contracts, including integration, wiring, fix, and docs units | Read/Write + local checks |
| Reviewer | `reviewer` | Audit diffs against plan, contracts, edge cases, security, and scope; answer the coordinator's verification questions | Read-only + read-only git |
| Verifier (optional) | `verifier` | Only when checks need multi-step environment setup or produce output too large to filter; otherwise the coordinator runs the one aggregate check itself | Read-only + Bash checks |

These roles must be installed: there are no built-in fallbacks. If the preflight fails or a launch fails, follow the Role Failure protocol in [references/coordination-patterns.md](references/coordination-patterns.md).

**Harness notes:** read [references/harness-notes.md](references/harness-notes.md) once, at the start of Phase 0. Each bundle carries the notes for its own harness: how to launch a role and escalate its model, whether isolated worktrees and a guard hook exist, and where the doctor lives. The rest of this skill is harness-neutral.

---

## Workflow

### Phase 0 — Preflight (Zero Tokens)

1. **Run the doctor** with **every role this run will use**. The example below lists the usual three; it is not a fixed list:
   ```bash
   node <bundle root>/scripts/doctor.mjs --roles explorer,implementer,reviewer --json
   ```
   - The bundle root is the plugin folder that holds `skills/`, so this skill's folder is `skills/orchestrator/` inside it. In an `.agents/` install, the script is `.agents/scripts/doctor.mjs`.
   - Run it from the project root, without `cd` into the bundle: the doctor reads the project's `.bibman/models.json` from the folder it runs in.
   - List every role the request or the pre-approved plan names, for example `verifier`, `lawgiver`, `worker-lite` or `formal-auditor`. A role missing from `--roles` is not checked, and its failure only shows up at launch.
   - If the plan you write in Phase 2 adds a role that was not checked, run the doctor again with every role of the run, the new one included, before launching it.
   - **Role models:** the doctor prints each role's model, effort and the layer it came from. The first layer that names a model wins:
     1. `--models role=model,…`, which you pass when the request names a model for a role (for example `--models implementer=opus`);
     2. the project's `.bibman/models.json`;
     3. the bundle.

     When a row says `launch it with model "<m>"`, pass that model on every launch of that role (the harness notes say how). Copy the table into the plan. Never change a role's model on your own: only the person sets it, in the request or in the approval answer. The one exception is the single-launch escalation in Core Principle 6.
2. **If the status is `INVALID_BUNDLE` or `HARNESS_MISMATCH`:** stop before planning. Report the doctor's errors and the fix (install the right bundle, or start a new session after installing), and ask whether to run again. **If it is `CONFIG_ERROR`** (an invalid `.bibman/models.json` or `--models`, or a model the harness cannot take per launch): stop, report the errors, and ask how to correct them. Report every `WARNING` line in the plan; never work around it.
3. **If the script does not exist** (a source checkout or a legacy install): state `Doctor preflight: not available` in one line and continue.
4. **Run guard (harnesses with a guard hook, see the harness notes):** where the bundle installs one, the preflight also starts a guard for this session. Until the run ends, it blocks:
   - launching an agent type that is not one of the plugin's roles, or a role this run's preflight did not declare;
   - an `implementer` launch whose brief has no Owned Files list, and `implementer` or `worker-lite` edits outside their owned files;
   - coordinator edits outside `.bibman/`;
   - `git` or `gh` typed by the coordinator.

   Where the harness allows it, the guard also sets each launch to the model the doctor's table gives its role; a single escalation above it is kept. A blocked call returns the reason: follow it instead of working around it. On every harness, with or without a guard, end the run with `node <bundle root>/scripts/doctor.mjs --end-run` after the final report. End it earlier only when the user asks you to work directly.

### Phase 1 — Intake & Parallel Exploration (Read-Only)

1. **Clarify the Goal:** Extract acceptance criteria, constraints, and non-goals from `$ARGUMENTS` and conversation context. If critical requirements are missing, ask concise clarifying questions immediately.
2. **Partition the Investigation:** Identify 1–3 orthogonal exploration slices (for example: entry points/API, core domain/state, tests/tooling). Skip explorers only when the request or earlier reports already name the relevant files and line ranges. Do not explore yourself: one explorer per slice.
3. **Write the Repo Map, only when you need it:** write it only when you cannot name the folders or files a slice covers (an unfamiliar repository, or a question nobody has located yet). Then run `node skills/orchestrator/scripts/repo-map.mjs --out .bibman/repo-map.md` once, from the project root, before the first explorer. It prints one summary line; the map (files and their exported symbols, within a size budget) stays on disk. Do not read it yourself. Name it in the Explorer Briefs whose slice is not located, and leave the template's `Start Here` section out of the others: a map only adds tokens to a brief that already says where to look.
4. **Launch Parallel Explorers:** Spawn `explorer` agents concurrently using the Explorer Brief template in [references/delegation-templates.md](references/delegation-templates.md). Pass each a bounded slice, concrete questions, and a compact return format with `path:line` citations.
5. **Synthesize Context Brief:** Merge explorer outputs into a short Context Brief covering relevant entry points, conventions, test commands, and constraints. Resolve any architectural ambiguities with the user before designing the plan.

### Phase 2 — Decomposition & Plan (MANDATORY APPROVAL GATE)

1. **Define Interface Contracts:** Freeze shared types, function signatures, API payloads, file paths, or schema shapes up front so parallel implementers build against exact contracts rather than assumptions.
2. **Decompose into Waves:** Break work into atomic Work Units grouped into dependency-ordered Waves:
   - Every Work Unit specifies: `ID`, `Objective`, `Owned Files` (writable), `Reference Files` (read-only), `Interface Contracts`, `Depends On`, and `Local Verification Command`.
   - Enforce disjoint `Owned Files` within every wave.
   - **Size Work Units for cost:**
     - merge units that touch the same module, or that would each change fewer than ~150 lines, into one unit;
     - run at most 3 `implementer` agents per wave;
     - fold shared-file wiring into the unit that owns those files, or into one integration unit after the wave.
   - **Acceptance Commands:** write every acceptance criterion as a command with its expected result (exit code, count, or output line). These commands, plus the `reviewer` verdict, are how you will decide (Core Principle 5).
3. **Choose Isolation Mode:**
   - Use **shared working tree** when file ownership is cleanly disjoint across 2–4 workstreams.
   - Use **isolated worktrees** when changes are broad, risky, touch overlapping build/test state, or run speculative refactors, if the harness provides them (see the harness notes and [references/coordination-patterns.md](references/coordination-patterns.md)). Without them, such a unit runs alone in its own wave.
   - **Worktree base:** a subagent's worktree must start from the branch this run works on. Where the harness creates it from another branch (Claude Code uses the default branch), every worktree brief starts with a sync step: the implementer merges the run's branch into its worktree with `ship.mjs merge-worktree` before editing. Otherwise it works on stale code.
4. **Present the Plan & STOP:** Output the plan using the Approval Gate Plan template in [references/delegation-templates.md](references/delegation-templates.md). Explicitly ask for approval to proceed. **Do not modify files or spawn `implementer` agents until the user approves.**
   - **Pre-approved runs** (`--approved` or `Approved plan:` in the invocation, Core Principle 4): print the plan anyway, state in one line that the run proceeds under explicit pre-approval and which marker was given, then continue to Phase 3.

### Phase 3 — Wave Execution & Integration

Execute one wave at a time in dependency order:

1. **Launch Wave N:** Spawn all Work Units in Wave N concurrently. Give each `implementer` a completely self-contained brief (Work Unit ID, Objective, Owned Files, Reference Files with the relevant line ranges, exact Interface Contracts, constraints, and Local Verification Command) using [references/delegation-templates.md](references/delegation-templates.md). Subagents do not see prior chat history unless you include it; a precise brief is cheaper than letting the agent rediscover context.
2. **Enforce Wave Boundary:** Wait for all agents in Wave N to report back before starting Wave N+1.
3. **Integrate & Check:**
   - From each report, confirm it lists only its `Owned Files` and states that the Interface Contracts are met.
   - Before the first merge, create the run's feature branch with `ship.mjs branch` (when the plan ships a branch), so the merges land on it. Merge worktree branches in Work Unit order with `ship.mjs merge-worktree` and `"removeWorktree": true`, which removes each merged worktree and its branch (see Shipping). A conflict aborts the merge and goes to an integration unit, together with any planned shared-file wiring (barrel exports, route tables, registries). A worktree the script could not remove (uncommitted changes) is listed in the report.
   - Run the wave's **one** aggregate check yourself, filtered, before unlocking Wave N+1.
   - Keep only a 3–5 line wave summary in the main thread. If the harness supports it, compact the conversation between waves.
4. **Failure & Re-Plan Rules:**
   - **A localized failure** or lint/test error inside an agent's owned scope: write a fix brief with the exact error, and send it to an `implementer`. Allow at most **2** targeted retries.
   - **A role that fails to launch** is not retried on another agent type: stop (Core Principle 7).
   - **Stop and re-plan with the user** if:
     - a second retry fails;
     - an `implementer` discovers an unowned file must change;
     - an Interface Contract must be altered mid-execution.

### Phase 4 — Independent Verification & Review

1. **Run the Aggregate Check:** After the final wave integrates, run the plan's Acceptance Commands as your one aggregate check (a single command such as `npm run verify` when one exists), filtered to exit codes, counts, and failing lines (for example `<cmd> 2>&1 | tail -40`). Record the exact commands, exit codes, and whether each matched its expected result. Delegate to `verifier` only under the conditions in the roster.
2. **Launch the Reviewer:** In parallel with the checks, spawn one `reviewer` using [references/delegation-templates.md](references/delegation-templates.md) and the rubric in [references/verification-checklist.md](references/verification-checklist.md). Escalate it to the high tier when the diff touches security-sensitive code (Core Principle 6).
3. **Triage Findings:**
   - **Blocker (`FAIL` or `Critical`/`High` findings):** run one remediation wave of fix briefs. Never fix anything yourself.
     - Fold all blockers into as few `implementer` units as ownership allows, and put "Fix" in each unit's description.
     - Re-run the aggregate check.
     - Run a **delta review** (`MODE: DELTA`: only the remediation diff plus the prior findings) instead of a full re-review.
     - If blockers remain after this cycle, stop and escalate to the user with diagnostics and options instead of looping.
   - **Non-blocking (`Medium`/`Low` findings):** fold them into the same fix briefs only if they are strictly within scope and safe, then re-verify. Otherwise, document them as explicit follow-ups.
4. **Report Final Outcome:** Present the Final Orchestration Report. It contains:
   - the exact commands run and their observed results against the expected ones;
   - file changes by wave, taken from the reports;
   - the review disposition;
   - any residual risks or untested paths.

   Never claim a check passed unless it was observed passing (by you or `verifier`) after the final edit. Then end the run: `node <bundle root>/scripts/doctor.mjs --end-run` (Phase 0). Run `/telemetry` only when the user asks for consumption data. Token figures appear only quoted from a `/telemetry` run or labeled "harness-reported, partial" (the counts a subagent launch returns are not its total); never present them as totals.

### Shipping (Commits, Pushes, Pull Requests, Worktree Merges)

The mechanical git and PR steps run through the zero-token ship script, never through `git` or `gh` typed by the coordinator or improvised by a subagent.

1. **Only when asked:** ship only what the approved plan or the user asks for (a commit, a push, a PR). Pushing and opening a PR publish work, so neither is ever implied.
2. **Write the spec** to `.bibman/ship.json` using the Ship Spec template in [references/delegation-templates.md](references/delegation-templates.md). Take the file list from the reports. The PR title and body are text you write, in the repository's language.
3. **Run it:**
   ```bash
   node skills/orchestrator/scripts/ship.mjs <branch|commit|push|pr|ship|merge-worktree> --spec .bibman/ship.json --json
   ```
   `ship` runs commit, push and pr in order and stops at the first failure. Add `--dry-run` to see the planned commands without running them.
   - **Work that arrived through worktree merges is already committed** by those merge commits. Ship it with `push` and `pr` on the branch created by `branch`. Use `commit` only for uncommitted changes, such as a docs unit run in the shared tree. A `commit` with nothing to commit is refused before it touches any branch.
4. **Read the result:**
   - `DONE`: quote the commit, branch and PR link in the report.
   - `REFUSED` (exit 1): report the reason and stop that step. The script refuses:
     - force pushes;
     - protected branches (`main`, `master`, plus any in the spec);
     - files outside the spec, and `.bibman/`;
     - a missing git identity;
     - an empty commit;
     - a merge conflict, which it aborts.

     Never work around a refusal with your own git commands.
   - `SPEC_ERROR` (exit 2): fix the spec and run it again.

---

## Optional Composition: Law-Guided Waves (`/proofstack`)

When delegating wave implementation to lower-quota models or enforcing immutable pre-wave invariants, compose `/orchestrator` with `/proofstack`:
- **Phase 2 (Freeze Contracts as `LAWS`):** Have `lawgiver` author immutable `lawFiles` (frozen contracts, property/regression tests) and run `node skills/proofstack/scripts/gate.mjs init-laws --from-spec <spec.json>` per Work Unit before Wave 1 begins.
- **Phase 3 (Law-Bounded Waves):** Run `worker-lite` subagents inside each wave's disjoint `Owned Files`, requiring `gate.mjs verify --laws <lawsPath>` (`ALL_LAWS_HOLD`, max 3 attempts) before unlocking the next wave.
- **Phase 4 (Receipt + Formal Audit):** Include `formal-auditor` (`gate.mjs check-receipt`) alongside the deterministic checks and `reviewer` to confirm cryptographic receipt freshness and check for vacuous proofs.

---

## Reference Map

- Prompt briefs, plan format, and report schemas: [references/delegation-templates.md](references/delegation-templates.md)
- Sizing matrix, disjoint ownership, worktree merges, the role failure protocol, and recovery: [references/coordination-patterns.md](references/coordination-patterns.md)
- How this bundle's harness launches roles, and which of worktrees and the guard hook it has: [references/harness-notes.md](references/harness-notes.md)
- Phase-gate checklists, severity rubric, and evidence integrity rules: [references/verification-checklist.md](references/verification-checklist.md)
