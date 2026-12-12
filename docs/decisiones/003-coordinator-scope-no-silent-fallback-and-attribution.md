# ADR 003: Coordinator scope, no silent fallback, and consumption attribution

- **Status:** Proposed
- **Date:** 2026-12-12
- **Scope:** what the high-tier coordinator of `/orchestrator`, `/proofstack` and `/security-audit` may do itself; what happens when a role fails to launch; subagent report size; and how `/telemetry` attributes consumption and shows deterministic engine use.
- **Supersedes:** the fallback rules for missing or failing roles in `src/skills/orchestrator/SKILL.md`, `references/coordination-patterns.md` and `src/skills/security-audit/SKILL.md`. It also amends the parts of [ADR 002](002-cost-weighted-budgets-and-explicit-plan-approval.md) decision 5 (coordinator step economy) that let the coordinator run checks itself. **Affects:** the three workflow skills and their references, `src/roles.json`, `src/skills/telemetry/` (script and `SKILL.md`), `docs/architecture.md`, `docs/roadmap.md`, `docs/budgets.md`.

## Context

The intended design has always been that the high-tier model **orchestrates, plans, designs and writes the instructions**, while subagents on cheaper models do the work: code, edits, commits, PRs. The high tier then checks the results and sends any fixes back to cheap agents. Measured runs show that this is not what happens.

**A real two-increment build (2026-12-11), measured with `/telemetry`:**

- The coordinator (Opus) took 191 steps, 1.6M new tokens and about 45% of the estimated cost. Each step re-read about 288k tokens of context.
- Its tool calls were:
  - about 90 steps of hands-on work: `node`, `sed`, `cat`, `git`, `gh` and `docker`, reading files, running checks and opening PRs itself;
  - 27 subagent launches;
  - about 27 harness bookkeeping steps (task list and turn wrap-up).
- All 24 subagents ran on Opus. The first three `implementer` launches failed: that plugin build declared another harness's tool names, so the agents had no tools. The skill's fallback rule then sent the coordinator to `general-purpose`, which inherits the coordinator's model. Nothing in the report said so until the transcript was read by hand.

**The calibration runs** (one implementer plus reviewer, explore only, and a security audit) behaved as designed: every role ran on its declared model. Even so, the coordinator was about two thirds of each run's cost.

**The skill itself sends the coordinator to do work:**

- Phase 3 asks it to integrate and smoke-check.
- Phase 4 asks it to run the deterministic checks itself, "a single aggregate command".
- Principle 2 lets it handle 1–2 file fixes directly.
- The fallback table maps every role to `general-purpose` when a custom agent is missing.

**`/telemetry` does not answer two questions:**

- **Who consumed what inside a run.** A session without subagents shows one coordinator line. It does not say whether the steps went to planning, reading code, running commands, git plumbing or bookkeeping.
- **Whether the zero-token engines ran.** In the measured sessions:
  - `/security-audit` did call `audit-scan.mjs preflight` and `blueprint`;
  - `/orchestrator` never called `gate.mjs`, since it only does so through `/proofstack`;
  - nothing in any report shows engine use.

## Options

### A. When a role fails to launch

- **F1 — Keep the fallback to `general-purpose`.** The run always finishes, but it can silently switch every subagent to the coordinator's model. That is the most expensive outcome, and it hides a broken install.
- **F2 — Fall back with an explicit model and a warning.** Cheaper than F1, but the run still continues on agents whose tools and limits are not the declared ones. The warning is easy to miss.
- **F3 — Stop and report.** The coordinator stops the run and reports the exact error, the likely cause and how to fix it (reinstall, start a new session, check the tool names). The person decides whether to run again. It costs one interrupted run per broken install, and it never spends on the wrong model.

### B. What the coordinator may do itself

- **S1 — Keep the current rules** (step economy only). The measurements already show this leaves about half the coordinator's steps on hands-on work.
- **S2 — Plan, instruct, decide; execute nothing.** Every read of code, edit, check, commit and PR goes to a subagent. This is the cleanest split. But each subagent launch has a fixed cost of about 12–25k new tokens, so a one-line check costs more delegated than run once.
- **S3 — Plan, instruct, decide, plus a short list of allowed direct actions.** The coordinator runs only:
  - the zero-token deterministic scripts (`gate.mjs`, `audit-scan.mjs`, `facts.mjs`, `telemetry.mjs`, `doctor.mjs`);
  - at most one aggregate verification command per wave, filtered to exit codes and failing lines.

  Everything else is delegated: reading code beyond subagent reports, edits, git and PR work, and docs. This keeps the S2 split, minus the launches that would cost more than they save.

### C. Who does git, PR and docs work

- **R1 — The `implementer`, as a "chore" work unit.** No new role, but it runs on the mid tier for work that needs no reasoning.
- **R2 — A new low-tier `integrator` role.** It commits, merges worktrees, opens PRs, and updates the changelog and docs from instructions the coordinator writes. It never decides scope. This adds one agent definition and one budget.

### D. Subagent report size

- **H1 — Keep "structured and short".** Reports have no limit today, and each stays in the coordinator's context for the rest of the session.
- **H2 — A hard limit.** At most about 40 lines in the report. Details (full findings, logs, diffs) go to a file the report names, which the coordinator reads only when it must.

### E. Consumption attribution in `/telemetry`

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
- **T3 — A "deterministic engines" section** listing each zero-token script call, with its subcommand, who ran it and its exit status. It also shows what each skill was expected to call: for example, `/security-audit` expects `audit-scan.mjs preflight`, and `/proofstack` expects `gate.mjs verify` and `check-receipt`. A missing expected call is flagged.

## Decision

- **A → F3.** No automatic fallback. If a role fails to launch, or the plugin's agents are not installed, the coordinator stops. It reports:
  - which role failed;
  - the exact error;
  - the likely cause;
  - the fix.

  It asks whether to run again. It never relaunches the work on another agent type or model on its own.
- **B → S3.** The coordinator plans, writes the briefs, launches subagents, reads their reports, runs the zero-token scripts and at most one filtered aggregate check per wave, decides, and asks the person. Integration, smoke checks, reading code, fixes and git or PR work are delegated. "Handle trivial fixes directly" stays only for a run that does not start the multi-agent workflow at all.
- **C → R2.** A new `integrator` role on the low tier, with a budget calibrated like the others.
- **D → H2.** A 40-line report limit, with details in a file named in the report.
- **E → T1, T2 and T3.** One report section each.
- **Fix loop:** when the reviewer or a check finds a problem, the coordinator writes a fix brief and sends it to a low-tier or mid-tier agent, then has the reviewer check the fix again. It does not fix anything itself.

## Consequences

- A broken install costs one stopped run with a clear message, instead of a full run on the coordinator's model.
- Coordinator steps should drop by roughly the hands-on share measured above. This will be measured with T1 and noted in `docs/budgets.md`; the coordinator budget is recalibrated afterwards.
- More subagent launches. Each has a fixed cost, so the per-wave check stays with the coordinator, under S3.
- **Quality is not measured by this ADR.** Moving work to cheaper agents can lower quality. Tracking review verdicts, fix rounds and first-pass test results, plus a side-by-side run on two models, is left for a later ADR. It is listed in the roadmap.
- `/telemetry` reports get longer, so T1–T3 appear as compact sections, and `--json` carries the full detail.

## Increments

1. **Telemetry attribution (E).** It comes first, so the effect of the skill changes can be measured:
   - steps and new tokens per activity;
   - scope warnings;
   - the deterministic engines section with expected calls per skill;
   - tests for each classification.
2. **No silent fallback and coordinator scope (A, B, D, fix loop):**
   - changes to the three workflow skills, their references and templates: the stop-and-report rule, the allowed-action list, the 40-line report limit and the fix loop;
   - contract tests like those for the approval gate.
3. **`integrator` role (C):** the neutral role definition, its prompt, an entry in `src/roles.json` with a preliminary budget, the build mappings for each harness, and the delegation template.
4. **Re-measure:** run the calibration scenarios again and compare coordinator steps and cost with `docs/budgets.md`. Then recalibrate the coordinator budget.

## Acceptance criteria

- A run whose role cannot launch ends with the error, the cause and the fix, and launches no `general-purpose` agent.
- `/telemetry report` shows steps and new tokens per activity for every run. It flags `general-purpose` runs and coordinator edits, and lists each zero-token script call, with missing expected calls flagged.
- In a re-measured "one implementer plus reviewer" run, the coordinator makes no edits and runs no commands outside the allowed list.
