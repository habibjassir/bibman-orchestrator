# ADR 003: Coordinator scope, no silent fallback, and consumption attribution

- **Status:** Accepted (increments 1–5 implemented; see `docs/budgets.md` for the re-measure)
- **Date:** 2026-12-12
- **Scope:**
  - what the high-tier coordinator of `/orchestrator`, `/proofstack` and `/security-audit` may do itself, and how that is enforced;
  - how an install is checked before planning, and what happens when a role fails to launch;
  - how mechanical git and PR work is done;
  - what verification means for the coordinator;
  - subagent report size;
  - how `/telemetry` attributes consumption, shows deterministic engine use, and records basic quality signals.
- **Supersedes:** the fallback rules for missing or failing roles in `src/skills/orchestrator/SKILL.md`, `references/coordination-patterns.md` and `src/skills/security-audit/SKILL.md`. It also amends the parts of [ADR 002](002-cost-weighted-budgets-and-explicit-plan-approval.md) decision 5 (coordinator step economy) that let the coordinator run checks itself.
- **Affects:**
  - the three workflow skills and their references;
  - `src/skills/telemetry/` (script and `SKILL.md`);
  - the Claude bundle (hooks and scripts) and `build/build.mjs`;
  - `docs/architecture.md`, `docs/roadmap.md` and `docs/budgets.md`.

## Context

The intended design has always been that the high-tier model **orchestrates, plans, designs and writes the instructions**. Subagents on cheaper models do the work: code, edits, commits and PRs. The high tier then checks the results and sends any fixes back to cheap agents. Measured runs show that this is not what happens.

**A real two-increment build (2026-12-11), measured with `/telemetry`:**

- The coordinator (Opus) took 191 steps, 1.6M new tokens and about 45% of the estimated cost. Each step re-read about 288k tokens of context.
- Its tool calls were:
  - about 90 steps of hands-on work: `node`, `sed`, `cat`, `git`, `gh` and `docker`, reading files, running checks and opening PRs itself;
  - 27 subagent launches;
  - about 27 harness bookkeeping steps (task list and turn wrap-up).
- All 24 subagents ran on Opus. The first three `implementer` launches failed because that plugin build declared another harness's tool names, so the agents had no tools.
  - The skill's fallback rule then sent the coordinator to `general-purpose`, which inherits the coordinator's model.
  - Nothing in the report said so until the transcript was read by hand.
  - The broken install could have been detected before planning: `scripts/doctor.mjs` already checks agent tool names.

**The calibration runs** (one implementer plus reviewer, explore only, and a security audit) behaved as designed: every role ran on its declared model. Even so, the coordinator was about two thirds of each run's cost.

**The skill itself sends the coordinator to do work:**

- Phase 3 asks it to integrate and smoke-check.
- Phase 4 asks it to run the deterministic checks itself.
- Principle 2 lets it handle 1–2 file fixes directly.
- The fallback table maps every role to `general-purpose` when a custom agent is missing.

**The rules are text only.** The approval gate showed this before ADR 002: a written rule is followed most of the time, not always. Claude Code can enforce rules at runtime with `PreToolUse` hooks, which a plugin can ship. Antigravity and the agents-only bundle have no equivalent.

**`/telemetry` does not answer three questions:**

- **Who consumed what inside a run.** A session without subagents shows one coordinator line. It does not say whether the steps went to planning, reading code, running commands, git plumbing or bookkeeping.
- **Whether the zero-token engines ran.** In the measured sessions:
  - `/security-audit` called `audit-scan.mjs preflight` and `blueprint`;
  - `/orchestrator` never called `gate.mjs`, since it only does so through `/proofstack`;
  - nothing in any report shows engine use.
- **Whether quality held.** Moving work to cheaper agents can cost rework. The transcripts already hold the reviewer's verdict, the fix rounds and the test results, but nothing reports them.

## Options

### A. When a role cannot launch

- **F1 — Keep the fallback to `general-purpose`.** The run always finishes, but it can silently switch every subagent to the coordinator's model. That is the most expensive outcome, and it hides a broken install.
- **F2 — Fall back with an explicit model and a warning.** Cheaper than F1, but the run still continues on agents whose tools and limits are not the declared ones. The warning is easy to miss.
- **F3 — Stop and report.** The coordinator stops and reports the exact error, the likely cause and how to fix it. The person decides whether to run again.
- **F4 — F3, plus a preflight before planning.** The coordinator runs `scripts/doctor.mjs` (zero tokens) before Phase 1. The doctor checks that every role it will use is installed, declares valid tools for this harness, and has a model. A broken install then stops the run before any planning is paid for. A launch failure later still stops as in F3.

### B. What the coordinator may do itself

- **S1 — Keep the current rules** (step economy only). The measurements already show this leaves about half the coordinator's steps on hands-on work.
- **S2 — Plan, instruct, decide; execute nothing.** Every read of code, edit, check, commit and PR goes to a subagent. This is the cleanest split. But each subagent launch has a fixed cost of about 12–25k new tokens, so a one-line check costs more delegated than run once.
- **S3 — Plan, instruct, decide, plus a short list of allowed direct actions.** The coordinator runs only:
  - the zero-token deterministic scripts (`doctor.mjs`, `gate.mjs`, `audit-scan.mjs`, `facts.mjs`, `telemetry.mjs`, and the ship script from C);
  - at most one aggregate verification command per wave, filtered to exit codes and failing lines.

  Everything else is delegated: reading code beyond subagent reports, edits, fixes and docs. This keeps the S2 split, minus the launches that would cost more than they save.

### C. Who does git and PR work

- **R1 — The `implementer`, as a "chore" work unit.** It needs no new role, but it puts mid-tier tokens on work that needs no reasoning.
- **R2 — A new low-tier `integrator` role.** It is cheaper than R1, but it still spends tokens on mechanical steps. A small model running `git` can also make mistakes that are hard to undo.
- **R3 — A zero-token ship script.** The coordinator writes a short JSON spec: branch, commit message, files, PR title and body. The script runs the commit, push and PR with fixed rules:
  - it never runs `push --force`;
  - it never commits outside the listed files;
  - it uses the configured git identity;
  - it fails with a clear error instead of improvising.

  Worktree merges follow the same pattern. Writing changelog and docs text stays a normal `implementer` work unit with owned files.

### D. What verification means

- **V1 — Leave it open.** The coordinator decides how to verify. In practice it reads diffs and files, which is the hands-on work B removes.
- **V2 — Verification is a verdict over evidence the coordinator does not produce.** The plan states acceptance criteria as commands with an expected result. After each wave, the coordinator decides from three inputs:
  - the result of those commands (its one allowed check, or the gate);
  - the reviewer's verdict;
  - the subagents' reports.

  It does not open diffs or source files. If the evidence is not enough to decide, it asks the reviewer a precise question instead of reading.

### E. Enforcing the coordinator's scope

- **E1 — Text rules plus telemetry warnings.** These work in every harness, but they are advisory: a breach is seen only afterwards.
- **E2 — Claude Code hooks in the Claude bundle.** While an orchestration is active, a `PreToolUse` hook blocks:
  - launching `general-purpose` or any undeclared agent type, which the hook can read from the launch's `subagent_type`;
  - `Edit`, `Write` and commands outside the allowed list, when the caller is the coordinator rather than a subagent.

  Each block returns a message saying what to delegate instead. Other harnesses keep E1. An orchestration is active when the run's marker file exists. A zero-token script writes the marker at Phase 3 and removes it at the end.

### F. Subagent report size

- **H1 — Keep "structured and short".** Reports have no limit today, and each one stays in the coordinator's context for the rest of the session.
- **H2 — A hard limit.** At most about 40 lines in the report. Details (full findings, logs, diffs) go to a file the report names, which the coordinator reads only when it must.

### G. Consumption attribution and quality signals in `/telemetry`

- **T1 — Steps and new tokens per activity** for every run. Each step is classified by the tools it called:
  - delegation;
  - reading code;
  - commands;
  - git and PR;
  - edits;
  - harness bookkeeping;
  - answering with no tool.
- **T2 — Scope warnings:**
  - a subagent run whose type is `general-purpose`, or not a declared role, while the roles were declared;
  - a coordinator that edited files or ran commands outside the allowed list from B.
- **T3 — A "deterministic engines" section.** It lists each zero-token script call with its subcommand, who ran it and its exit status. It also shows what each skill was expected to call, and flags a missing expected call:
  - `/orchestrator` expects `doctor.mjs`;
  - `/security-audit` expects `audit-scan.mjs preflight`;
  - `/proofstack` expects `gate.mjs verify` and `check-receipt`.
- **T4 — Basic quality signals** per run, read from the same transcript:
  - the reviewer's verdict and its findings by severity;
  - the number of fix rounds per work unit;
  - whether the acceptance commands passed on the first attempt.

  These are signals, not a quality score. A side-by-side comparison of two models on the same task needs its own runs and is left for later.

## Decision

- **A → F4.**
  - Preflight with `doctor.mjs` before Phase 1. If it fails, stop with its findings and the fix.
  - No automatic fallback. If a role fails to launch later, stop and report the role, the exact error, the likely cause and the fix, then ask whether to run again.
  - Never relaunch the work on another agent type or model on its own.
- **B → S3.**
  - The coordinator plans, writes the briefs, launches subagents, reads their reports, runs the zero-token scripts and at most one filtered aggregate check per wave, decides, and asks the person.
  - Integration, smoke checks, reading code, fixes and docs are delegated.
  - "Handle trivial fixes directly" stays only for a run that does not start the multi-agent workflow at all.
- **C → R3.** A zero-token ship script for commits, pushes, PRs and worktree merges. Changelog and docs text is an `implementer` work unit. No `integrator` role.
- **D → V2.** Acceptance criteria are written as commands in the plan, and the coordinator decides from evidence it does not produce.
- **E → E2 in the Claude bundle, E1 elsewhere.**
  - The first step of that increment is to confirm that the hook input tells the coordinator apart from a subagent.
  - If it does not, the hook only blocks undeclared agent types, which the launch input does show. The coordinator's edits then stay a text rule plus the T2 warning.
- **F → H2.** A 40-line report limit, with details in a file named in the report.
- **G → T1, T2, T3 and T4,** one report section each.
- **Fix loop:** when the reviewer or a check finds a problem, the coordinator writes a fix brief and sends it to a low-tier or mid-tier agent. The reviewer then checks the fix again. The coordinator does not fix anything itself.

## Consequences

- **A broken install** is caught before planning in most cases. When it is caught later, it costs one stopped run with a clear message, instead of a full run on the coordinator's model.
- **Coordinator steps** should drop by roughly the hands-on share measured above. T1 will measure the drop, it will be noted in `docs/budgets.md`, and the coordinator budget is then recalibrated.
- **Git and PR work costs no tokens.** The rules that protect history are in code, not in a prompt. The ship script is new code to maintain and test.
- **In the Claude bundle, a coordinator that tries to do work itself is blocked at runtime,** with a message that says what to delegate. Other harnesses get warnings after the fact.
- **There are more subagent launches.** Each has a fixed cost, so the per-wave check stays with the coordinator.
- **Plans take a little longer to write,** because acceptance criteria must be commands. That is the price of a coordinator that does not read code.
- **Quality** is observed through signals (T4), not proven. The side-by-side model comparison, evaluation suites and a durable state file for resuming runs across sessions are left for a later ADR 004, listed in the [roadmap](../roadmap.md).
- **`/telemetry` reports get longer.** T1–T4 appear as compact sections, and `--json` carries the full detail.

## Increments

1. **Telemetry attribution and quality signals (G).** This comes first, so the effect of the skill changes can be measured:
   - steps and new tokens per activity;
   - scope warnings;
   - the deterministic engines section with expected calls per skill;
   - review verdicts, fix rounds and first-pass results;
   - tests for each classification.
2. **Preflight, no silent fallback and coordinator scope (A, B, D, F and the fix loop):**
   - the three workflow skills, their references and templates:
     - the doctor preflight;
     - the stop-and-report rule;
     - the allowed-action list;
     - acceptance criteria as commands;
     - the 40-line report limit;
     - the fix loop;
   - contract tests like those for the approval gate.
3. **Ship script (C):**
   - the zero-token script with its JSON spec, commit, push, PR and worktree merge;
   - tests for its refusals (force push, files outside the spec, missing identity);
   - the delegation template that tells the coordinator how to write the spec.
4. **Hooks in the Claude bundle (E):**
   - confirm what the hook input exposes;
   - add the hook, the run marker and the build wiring;
   - tests that the hook blocks undeclared agent types and, if possible, coordinator edits.
5. **Re-measure:** run the calibration scenarios again, compare coordinator steps, cost and quality signals with `docs/budgets.md`, then recalibrate the coordinator budget.

## Acceptance criteria

- A run with a broken role definition stops at the doctor preflight, before Phase 1, with the doctor's findings.
- A role that fails to launch later ends the run with the error, the cause and the fix, and no `general-purpose` agent is launched.
- `/telemetry report` shows, for every run:
  - steps and new tokens per activity;
  - warnings for `general-purpose` runs and coordinator edits;
  - each zero-token script call, with missing expected calls flagged;
  - the reviewer's verdict, fix rounds and first-pass results.
- In the Claude bundle, launching an undeclared agent type during an orchestration is blocked by the hook.
- In a re-measured "one implementer plus reviewer" run:
  - the coordinator makes no edits and runs no commands outside the allowed list;
  - its commit and PR go through the ship script.
