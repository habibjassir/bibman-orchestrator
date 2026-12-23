# ADR 005: Portable workflow guard, role model assignment and token controls

- **Status:** Accepted. Increment 1: Claude Code and Antigravity probes done. Increment 2: done. Increment 3: done in Claude Code and Antigravity. Increment 4: done. Increment 5: done; the measurements are in `docs/budgets.md`.
- **Date:** 2026-12-12
- **Scope:**
  - how each role's model (and reasoning effort) is chosen, shown and enforced on every harness;
  - which parts of the workflow are enforced by a deterministic guard instead of skill text, and on which harnesses;
  - hard per-role limits and per-role token controls borrowed from other agent harnesses.
- **Builds on:**
  - [ADR 001](001-harness-specific-bundles.md) (one bundle per harness);
  - [ADR 003](003-coordinator-scope-no-silent-fallback-and-attribution.md), decision E: "E2 in the Claude bundle, E1 elsewhere". This ADR revisits the "elsewhere" part, because other harnesses now have pre-tool hooks.
- **Number:** ADR 004 stays reserved for evaluation and durable runs (see the [roadmap](../roadmap.md)).
- **Affects:**
  - `src/roles.json`, `src/presets.json`, `src/roles/*.md` and `build/build.mjs`;
  - `src/doctor/doctor.mjs` and `src/hooks/claude-hook.mjs`;
  - the harness notes, the approval gate template and `/telemetry`;
  - `docs/release-testing.md`, `docs/architecture.md` and `docs/roadmap.md`.

## Context

Two goals drive every workflow change: **spend as few tokens as the task allows**, and **make the harness follow the workflow** instead of hoping the model does. Today:

- **Model assignment is fixed when the bundle is built.**
  - Presets map tiers to models, and `bibman.config.json` can set a model per role.
  - An installed plugin cannot be changed per project.
  - The doctor checks that each role declares a model, but it does not show the resolved table.
- **The guard hook exists only in the Claude bundle.**
  - The Antigravity harness notes say "no guard hook", based on what we knew when ADR 003 was written.
  - Even in Claude Code, the hook checks that a launched role is installed, not that the preflight declared it. It does not check models, owned files or approval.
- **Hard limits do not match the budgets.**
  - `maxTurns` in the role files was set by hand. The calibrated budgets in `src/roles.json` came later:

    | Role | `maxTurns` | Budget `maxSteps` |
    |---|---|---|
    | explorer | 15 | 7 |
    | implementer | 25 | 24 |
    | reviewer | 15 | 27 |
    | verifier | 10 | 29 |
    | lawgiver | 25 | 18 |
    | worker-lite | 25 | 5 |
    | formal-auditor | 20 | 5 |
    | security-scout | 12 | 7 |
    | security-auditor | 10 | 7 |

  - Reviewer and verifier budgets are above their `maxTurns`, so a telemetry step and a harness turn are not the same unit. That has to be measured before one can be derived from the other.
- **No role sets its reasoning effort.** Every subagent runs at the session's effort, so an explorer can think as long as the coordinator does.
- **Every subagent loads the project's instruction files** (`CLAUDE.md` in Claude Code), even read-only roles that only need their brief.

### What other harnesses do (surveyed 2026-12-12)

| Harness | Model per agent | Hard limits | Restrictions | Pre-tool hook | Record of what ran |
|---|---|---|---|---|---|
| Claude Code | `model` per launch > agent `model` > `CLAUDE_CODE_SUBAGENT_MODEL` > session (since 2.1.251); `_FORCE=1` overrides all. `effort` per agent. | `maxTurns` | `tools`, `disallowedTools`; `omitClaudeMd` | `PreToolUse` (deny; `updatedInput` reported), `SubagentStop`, `UserPromptSubmit`; `agent_id`/`agent_type` inside subagents | transcripts |
| Antigravity | `Model` per `invoke_subagent` | none known | per-agent tools | `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop`, `SessionStart`; **plugin-level `hooks.json`**; `decision: "deny"`; `overwrite` merges into the tool args; stdin has `modelName`, `lastUserInput`, `conversationId`; no documented subagent field | `transcriptPath` |
| Codex CLI | `model` and `model_reasoning_effort` per agent file, defaults under `[agents]` | `max_threads`, `max_depth` | sandbox inherited by subagents | `hooks.json` with `PreToolUse` (deny), `SubagentStart`, `SubagentStop`, `UserPromptSubmit` | transcripts |
| Gemini CLI | `model` per agent, defaults to the session | `max_turns`, `timeout_mins` | `tools` with wildcards; policy engine (allow, deny, ask) | `BeforeTool` and others | transcripts |
| OpenCode | `model` per agent (`provider/model#variant`); subagents default to the caller's model | — | per-agent `permission` for `edit`, `bash` patterns, and `task` (which subagent types may be launched) | plugins | sessions |
| Roo Code | sticky model per mode | — | tool groups per mode, `edit` limited by `fileRegex` | — | `attempt_completion` result only |
| Hermes Agent | global `delegation.model`, default inherit; plugin `model_map` lets the parent pick a **named** option, never a raw ID | `max_iterations`, `max_spawn_depth` (default 1) | children cannot ask the user, write memory or delegate | — | `route` field with provider, model and fallback |
| Aider | architect and editor models | — | — | — | — |

Aider adds one more idea: a **repo map** built without a model, with a token budget (`--map-tokens`), so the model does not spend steps exploring.

**What they share:**

1. **No harness asks which models to use at the start of a task.** They read configuration in layers with a clear precedence, and the default is to inherit the parent's model.
2. **Workflow rules are enforced by deterministic pre-tool hooks**, and Claude Code, Antigravity, Codex and Gemini CLI all have one now. The hook decides allow or deny from the tool name and its input, which is what our `decide` function already does.
3. **Hard limits per agent:** turns, time, depth and parallel threads.
4. **Narrow permissions per agent:** by tool, by path (`fileRegex`), by which agents may be launched (`task`), and no nested delegation or questions to the user from children.
5. **Token controls per agent:** reasoning effort, skipping project instructions, and context built without a model.
6. **A record of what actually ran**, separate from what was declared.

## Options

### A. Model assignment

- **A1. Ask at the start of every skill.**
  - Costs one extra coordinator turn: an estimated 2–5 cents on the high tier, and one step of its budget.
  - Stops every run, including pre-approved runs and runs with no person present.
  - No surveyed harness does this.
- **A2. Build time only (today).** Cheap, but an installed plugin cannot be adjusted per project, and the resolved choice is invisible.
- **A3. Layered precedence, shown and enforced.**
  - The order, highest first:
    1. `--models role=model,…` in the invocation;
    2. a project file, `.bibman/models.json`;
    3. the preset or `bibman.config.json` used at build time;
    4. `inherit`.
  - The doctor prints the resolved table (role, tier, model, effort, which layer it came from). The table also goes into the approval gate plan, so a change costs no extra turn.
  - Where the harness takes a model per launch, the guard checks each launch against the table (C2).

### B. The guard on other harnesses

- **B1. Skill text plus `/telemetry` after the fact (today, outside Claude Code).**
- **B2. One harness-neutral guard core with a thin adapter per harness.**
  - The pure `decide` function takes a normalized call: tool kind (launch, edit, shell, read), role, model, path, command, and whether the caller is the coordinator.
  - Each adapter maps its harness's hook input and output: Claude Code `PreToolUse` and `permissionDecision`; Antigravity `toolCall` and `decision`.
  - The build writes the plugin-level `hooks.json` for each bundle that supports one.
  - Codex and Gemini CLI get adapters when they get bundles.

### C. What the guard enforces (additions)

- **C1. Declared roles only:** a launch must be one of the roles the preflight declared, not just any installed role.
- **C2. Model per launch:** a launch whose model differs from the resolved table is denied, and the reason names the model to use. Where the harness can rewrite the input (Claude Code `updatedInput`, Antigravity `overwrite`), the guard may set the model instead, after a probe confirms it works.
- **C3. Owned files:**
  - Write roles may edit only the files their wave owns. This is the same idea as Roo Code's `fileRegex`.
  - `worker-lite` may never edit frozen law files.
  - Today the gate catches these after the fact, which costs a wasted attempt.
- **C4. Approval before implementation:**
  - `implementer` and `worker-lite` launches are denied unless a message from the person arrived after the plan file was written. Claude Code's `UserPromptSubmit` and Antigravity's `lastUserInput` are channels the model cannot write to.
  - This proves a person answered, not what they answered. Whether the answer is an approval is still read by the coordinator.

### D. Hard limits

- **D1. Hand-set `maxTurns` (today).** Inconsistent with the budgets, as the table above shows.
- **D2. Derive from the budget at build time.** `maxTurns` (and Gemini CLI's `max_turns` when it gets a bundle) is computed from `roles.<name>.budget.maxSteps` with a margin, once telemetry has measured how steps relate to turns.

### E. Token controls per role

- **E1. Reasoning effort per role** in `src/roles.json`.
  - It is written to Claude Code's `effort` and to Codex's `model_reasoning_effort`.
  - Harnesses without the setting ignore it, and the doctor says so.
  - The starting values get calibrated like the budgets: `low` for explorer, verifier and security-scout; the session's effort for the high tier.
- **E2. Skip project instruction files for read-only roles** (Claude Code `omitClaudeMd`) whose brief carries all they need: explorer, verifier and security-scout. The saving is measured before it is kept.
- **E3. Warn about overrides in the environment.**
  - The doctor reports `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` and `CLAUDE_CODE_SUBAGENT_EFFORT` when they are set, because they can replace the role table without anyone noticing.
  - This costs no tokens.
- **E4. A zero-token repo map script:**
  - a file list with exported symbols and a size budget, in the style of Aider's repo map;
  - the coordinator and the explorer start from it instead of spending steps on listing and grepping;
  - kept only if telemetry shows fewer explorer steps.

### Not adopted

- **Preloading skills into subagents** (Claude Code `skills` frontmatter). It injects their full text into every launch.
- **Nested delegation.** No role may launch agents, the same default as Hermes (`max_spawn_depth` 1) and Codex (`max_depth`).
- **Background or asynchronous subagents.** They break the order of waves and the approval gate.
- **A separate architect and editor pair** (Aider). The tiers already split planning from editing.

## Decision

- **A3,** with the doctor's table and the approval gate as the only places the assignment is shown. There is no question at start-up.
- **B2,** starting with Claude Code and Antigravity.
- **C1, C2 and C3.** In Claude Code, C2 rewrites the model instead of denying the launch (see the probe results).
- **C4 is dropped in Claude Code:** the probe showed that `UserPromptSubmit` also fires for messages that do not come from the person. In Antigravity it depends on what `lastUserInput` holds (H1).
- **D2,** after the step and turn measurement.
- **E1, E2, E3 and E4,** each kept only if telemetry shows the saving without a loss in the quality signals.

## Consequences

- **The model table is visible before every run and costs no extra turn.** Changing it for a project is one file or one flag.
- **On Antigravity, the guard can block what today is only checked afterwards,** if the probes confirm plugin hooks load. The Antigravity harness notes merged with the release test matrix are then outdated on this point, and are corrected in increment 1.
- **More of the workflow lives in code.** The guard and its adapters need tests per harness, and every adapter is one more thing a harness update can break. The release test matrix gets negative scenarios for each new rule.
- **Per-role effort and skipped instruction files lower subagent cost**, but can lower quality. That is why each is measured before it is kept.
- **The guard is only as good as what the hook input shows.** Where a harness does not tell the coordinator apart from a subagent (Antigravity documents no such field), coordinator-only rules stay text plus telemetry on that harness.

## Probe results

### Claude Code 2.1.345 (2026-12-13, UTC)

The probe ran in a temporary project with a hook that logged every input. It launched one agent declared on `sonnet` twice, both times with `model: "sonnet"`:

| Question | Result |
|---|---|
| Does `updatedInput` on an `Agent` launch change the model that runs? | **Yes.** The launch rewritten to `haiku` ran on `claude-haiku-5-5`; the control launch ran on `claude-sonnet-5-5`. `agent-<id>.meta.json` records the model after the rewrite (`"model": "haiku"`), so `/telemetry` can read the launched model from there. |
| Does `UserPromptSubmit` fire only for messages from the person? | **No.** It also fired for the brief sent by the session that started this one, and for every subagent hand-back. It cannot prove that a person answered the plan, so C4 is dropped in Claude Code. |
| Does `SubagentStop` fire, and with which fields? | **Yes,** with `agent_type`. Nothing uses it yet. |

**Consequence for increment 3:** where the resolved table names a model for the role, the guard sets it with `updatedInput` instead of denying the launch. This costs no retry and no tokens. A denial is kept only for what cannot be rewritten: undeclared roles and edits outside the owned files.

### Claude Code: steps against turns (2026-12-13, UTC)

Two agents on Haiku ran echo commands under a low `maxTurns`:

| Agent | `maxTurns` | Asked for | Ran | Ended |
|---|---|---|---|---|
| one call per message | 3 | 6 calls, one per message | 3 calls in 3 model responses | stopped at the limit, no report |
| parallel first | 2 | 3 calls in one message, then 2 alone | 4 calls in 2 model responses | stopped at the limit, no report |

- **One turn is one model response,** the same unit as a `/telemetry` step (one per `message.id`). Parallel tool calls in one response count as one turn.
- **A role that reaches its limit stops without a report.** The coordinator is told `stopped at its N-turn limit (partial result)` and can send it one message to continue.
- None of the 80 subagent runs on record reached its limit. The real build in `docs/budgets.md` measured implementers at up to 40 steps, above the old `maxTurns: 25`; they ran as `general-purpose` agents, which have no limit.

### Antigravity (2026-12-14, UTC)

The probe plugin (`hooks.json` at the plugin root, `matcher: "*"`) ran in a live Antigravity conversation: one marker `run_command` to deny, plus two `research` subagents launched with `Model: "flash"` — one control and one rewritten to `"flash_lite"`.

| Question | Result |
|---|---|
| Does `hooks.json` inside a plugin load? | **Yes.** It must sit at the plugin root (`<plugin>/hooks.json`, not `hooks/hooks.json`) and takes effect on the next turn without restarting. The hook runs with `cwd` in the plugin folder and receives `PLUGIN_ROOT` and `PLUGIN_DATA`. |
| Does `decision: "deny"` stop a tool call? | **Yes.** The marker `run_command` was hard-blocked (`tool call denied by pre-tool hook`). |
| Does `overwrite` on `invoke_subagent` change the model that runs? | **Yes.** The control launch ran on `gemini-4-hydrogen-tiered-high`; the launch overwritten to `flash_lite` ran on `gemini-3.5-flash-lite` (confirmed in both subagent transcripts). Antigravity also tells the caller `Changed: Model`. |
| Does `PreToolUse` fire inside subagents, and does any field tell them apart? | **Yes, both.** `PreToolUse` fires on every subagent tool call and carries `rootConversationId`: in the coordinator `conversationId === rootConversationId`; inside a subagent `conversationId !== rootConversationId` (`rootConversationId` is the coordinator's id). No role name (`agent_type`) is included. |
| What does `lastUserInput` hold? | The human prompt in the coordinator (unchanged after subagent return messages), and `""` inside subagents. |
| What argument name do file tools use? | `Path` (capital P), not `TargetFile` or `path`. |

**Consequence for increment 3:** `antigravity-hook.mjs` ships in the Antigravity bundle (root `hooks.json` -> `scripts/bibman-hook.mjs`), uses `rootConversationId` to separate the coordinator from subagents and share the run marker under `PLUGIN_DATA/runs`, reads `args.Path`, and enforces both launch rules (C1, C2) and coordinator scope (no coordinator edits outside `.bibman/`, no coordinator `git` or `gh`). Per-role subagent edit checks (C3) remain text plus gate/telemetry because no subagent role field is passed.

## Increments

1. **Probes.** Cheap live checks, with the results written into the harness notes:
   - **Claude Code:**
     - does `updatedInput` on an `Agent` launch change the model that runs?
     - does `UserPromptSubmit` fire for messages sent by another session?
   - **Antigravity:**
     - does a `hooks.json` inside the plugin load?
     - does `PreToolUse` fire inside `invoke_subagent` subagents, and does any field (`conversationId`) tell them apart?
     - does `overwrite` on `invoke_subagent` change `Model`?
2. **Model assignment (A3, E1, E3).** Done:
   - `effort` in the role schema;
   - `.bibman/models.json` and `--models`;
   - the doctor's resolved table and environment warnings;
   - the approval gate template;
   - `/telemetry` uses the run's resolved table as the declared model, so a legitimate override is not reported as drift.

   Decided while building it:
   - **Effort is fixed when the bundle is built.** Claude Code takes `effort` only from the agent file, never per launch, and Antigravity has no setting. So `.bibman/models.json` and `--models` change models only, and an `effort` key there is a `CONFIG_ERROR`.
   - **A per-run model in Claude Code is an alias** (`sonnet`, `opus`, `haiku` or `fable`), the values the `Agent` tool takes. A full model id, or `inherit`, can only be set at build time.
   - **The bundle's own table is `roles.json`,** shipped at the root of the Claude Code and Antigravity bundles, so the doctor knows each role's tier for a per-tier override.
   - **Starting effort:** `low` for `explorer`, `verifier` and `security-scout`. Increment 5 changed it for `verifier` and `security-scout`.
3. **Portable guard (B2, C1–C3):**
   - the normalized `decide` core;
   - the Claude Code and Antigravity adapters;
   - plugin-level `hooks.json` in the Antigravity bundle;
   - tests per rule and per adapter.

   Done in Claude Code. The core (`src/hooks/guard-core.mjs`) is pure. `guard-state.mjs` reads the run state, and the Claude Code hook ships with both. Decided while building it:
   - **Owned Files come from the implementer briefs.** The hook reads the `Owned Files` list of each `implementer` launch and keeps the union for the run. An `implementer` brief without that list is denied, so the coordinator rewrites it from the template. The union is per run, not per unit: Claude Code does not tell which launch a subagent's edit belongs to, so two units of a wave can still edit each other's files. The reviewer's scope check still covers that.
   - **`worker-lite` limits come from the frozen manifests** (`.proofstack/*.laws.json`) created during the run: its edits must be in `ownedFiles` and never in `lawFiles`.
   - **The model rewrite follows the table, with one exception.** A launch above the table's model (in cost order: `haiku`, `sonnet`, `opus`, `fable`) is kept, as the single-launch escalation of the orchestrator's Core Principle 6. A role whose table model is `inherit` or a full id launches without `model`.
   - **Only a table and manifests from this run apply.** The hook records the project folder at the preflight and ignores a table or manifest written before the run started. A role missing from the table keeps its launch model untouched, so a second preflight lists every role of the run.
   - **A second preflight adds roles to the run** instead of starting a new one.
   - **Antigravity:** after H1 confirmed root `hooks.json`, `overwrite` on `Model`, `PLUGIN_DATA`, and `rootConversationId`, the adapter enforces launch rules (C1, C2) and coordinator scope (no coordinator edits outside `.bibman/`, no coordinator `git` or `gh`), using `rootConversationId` to separate coordinator calls from subagents and share the run marker. `overwrite` cannot remove a key, so a launch that must drop `Model` is denied with the reason. Subagent per-role edit rules (C3) remain text plus gate/telemetry because no role name is passed. It now ships in the Antigravity bundle.
4. **Limits and token controls (D2, E2, E4):**
   - the step and turn measurement;
   - `maxTurns` from the budgets;
   - `omitClaudeMd` for read-only roles;
   - the repo map script.

   Done. Decided while building it:
   - **`maxTurns` is twice the role's `maxSteps`, and never under 20.** A limit cuts the report together with the work, so it is only a stop for a runaway, well above the soft budget. Several budgets come from one or two runs, which is why the floor exists. `maxTurns` left the neutral role files: the build computes it from `src/roles.json`.
   - **`omitClaudeMd` goes to `explorer`, `verifier` and `security-scout`,** as `omitProjectInstructions` in the role catalog. The harness notes tell the coordinator to put every convention or command they need in the brief.
   - **The repo map is a file, not output.** `repo-map.mjs --out .bibman/repo-map.md` prints one summary line. Explorers read the map; the coordinator does not. It lists files from `git ls-files` with the exported symbols of source files, within 12,000 bytes by default.
   - **Increment 5 decides whether `omitClaudeMd` and the repo map stay,** from the explorer and verifier steps and new tokens.
5. **Re-measure and record:**
   - the calibration scenarios on both harnesses;
   - `docs/budgets.md`;
   - new negative scenarios in `docs/release-testing.md`: a wrong model, an edit outside the owned files, and a launch before approval.

   Decided from the measurements ([budgets](../budgets.md)):
   - **`explorer` keeps `effort: low` and `omitClaudeMd`.** They cut its cost by 38% with no loss in its answers.
   - **`verifier` loses `effort: low`.** It misreported or skipped the cause of a failure in 2 of 4 runs, for a saving of 13–17%.
   - **`security-scout` moves to `effort: high`.** Lower effort missed a real bug that the `high` runs found. The evidence is thin (two runs per variant).
   - **`omitClaudeMd` stays on the three roles.**
   - **The repo map becomes conditional.** The coordinator writes it only when it cannot name where a slice lives. Otherwise it costs more than it saves.

## Acceptance criteria

- `doctor.mjs --roles …` prints each role's model, effort and source layer, and warns when an environment variable overrides them.
- A launch with a model that differs from the resolved table is denied, or rewritten where the probe allowed it. On Claude Code that holds always; on Antigravity it holds if increment 1 confirms plugin hooks.
- An `implementer` edit outside its wave's owned files and a `worker-lite` edit to a frozen law file are both denied at edit time.
- A launch of a role the preflight did not declare is denied.
- In the re-measured runs, read-only roles show fewer new tokens than in `docs/budgets.md`, with no drop in the review verdicts or first-pass results.

## Sources

- Claude Code: [subagents](https://code.claude.com/docs/en/sub-agents), [hooks](https://code.claude.com/docs/en/hooks)
- Antigravity: [hooks](https://antigravity.google/docs/hooks)
- Codex CLI: [subagents](https://developers.openai.com/codex/subagents), [hooks](https://developers.openai.com/codex/hooks)
- Gemini CLI: [subagents](https://www.geminicli.com/docs/core/subagents), [hooks](https://geminicli.com/docs/hooks/), [policy engine](https://geminicli.com/docs/reference/policy-engine/)
- OpenCode: [agents](https://opencode.ai/docs/en/agents/), [permissions](https://opencode.ai/docs/permissions/)
- Roo Code: [custom modes](https://docs.roocode.com/features/custom-modes), [boomerang tasks](https://docs.roocode.com/features/boomerang-tasks)
- Hermes Agent: [delegation](https://hermes-agent.nousresearch.com/docs/user-guide/features/delegation)
- Aider: [repo map](https://aider.chat/docs/repomap.html), [chat modes](https://aider.chat/docs/usage/modes.html)
