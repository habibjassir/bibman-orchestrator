# ADR 002: Cost-weighted budgets, measured calibration, and explicit plan approval

- **Status:** Accepted (increments 1–3 implemented; increment 4, `telemetry watch`, optional and pending)
- **Date:** 2026-12-11
- **Scope:** `/telemetry` budget metrics and verdicts, the budget schema in `src/roles.json`, the `/orchestrator` approval gate, coordinator step economy, and token figures in coordinator reports.
- **Supersedes:** none. **Affects:** `src/roles.json`, `src/skills/telemetry/` (script and `SKILL.md`), `src/skills/orchestrator/SKILL.md` and its references, `src/skills/security-audit/SKILL.md`, `docs/architecture.md`, `docs/roadmap.md`.

## Context

Three measured Claude Code sessions with the `v0.3.0-rc.2` Claude bundle, read from their transcripts with `/telemetry`, show where tokens go. The estimated cost uses Anthropic API list prices: Opus 5.5 at $4 / $20 per million input / output tokens, Sonnet 5.5 at $2 / $10. Cache reads cost 0.05× input and 5-minute cache writes 1.25× input.

| Run | Role | Model | Steps | New tokens¹ | Cache reads | Est. cost |
| --- | --- | --- | --- | --- | --- | --- |
| Explain a function (no subagent) | coordinator | Sonnet 5.5 | 10 | 61k | 838k | ~$0.28 |
| Explore only | coordinator | Opus 5.5 | 3 | 46k | 199k | ~$0.31 |
| | explorer | Sonnet 5.5 | 6 | 46k | 111k | ~$0.18 |
| One implementer + one reviewer | coordinator | Opus 5.5 | 13 | 76k | 1.20M | ~$0.74 |
| | implementer | Sonnet 5.5 | 11 | 44k | 274k | ~$0.20 |
| | reviewer | Sonnet 5.5 | 4 | 27k | 59k | ~$0.09 |

¹ New tokens are input + cache writes + output, counting each token once. Cache re-reads are left out.

What the numbers show:

- **The coordinator's context is mostly the harness, not the skill.**
  - Every Claude Code session starts at about 75–80k tokens of context, including one in another repository that never loaded the skill.
  - The `/orchestrator` `SKILL.md` adds about 3k tokens.
  - The current `coordinatorBudget.maxAvgContextTokens: 60000` is below the floor, so every run reports `OVER_BUDGET`. That budget was set by hand, not from measurements.
  - Subagents start at 12–14k, because their windows are isolated.
- **Cost follows coordinator steps.** Each coordinator step re-reads the whole context, 75k to 109k in the implementer run. In that run the coordinator was about 72% of the estimated cost, and the two subagents together about 28%.
- **Summed totals mislead.** `maxTotalTokens` adds cache reads, cache writes, input and output as if they cost the same.
  - In the implementer run, cache reads were 91% of all tokens but about a quarter of the estimated cost.
  - Cache writes and output, 9% of the tokens, were about three quarters of it.
  - One output token costs as much as 100 cache-read tokens.
- **The approval gate was skipped.**
  - `SKILL.md` declares a mandatory approval gate: "Never write code … before presenting the structured plan and receiving explicit user approval."
  - In the implementer run, the coordinator treated an imperative task brief as approval and launched the implementer without stopping.
  - The rule as written leaves no legitimate path for unattended runs, so the model improvised one.
- **Token figures in coordinator reports are wrong.**
  - The coordinator reported the implementer at "about 36.7k tokens". The transcript shows 318k in total, 44k of them new.
  - The figure the coordinator receives from the harness is partial, and the report presents it as the total.
- **The documentation has drifted.** `src/skills/telemetry/SKILL.md` and `src/skills/security-audit/SKILL.md` still say budgets live in `adapters/presets.json`. Since ADR 001 they live in `src/roles.json`.
- **The budgets are not enforced.** No harness enforces a token budget declared by a plugin; Claude Code enforces `maxTurns` only. Budgets can only be measured after a run or watched during it. The only way to stop work is to stop the session or the subagent.

### How the platform handles consumption (inspiration)

- **Task budgets (Claude API, beta):**
  - an advisory token budget that the model sees as a countdown and paces itself against;
  - it counts each token once, so history re-read within a turn adds nothing;
  - minimum 20k.
- **Effort levels:** they trade depth of thinking and the number of tool calls against tokens. `low` is the documented setting for subagents and simple tasks.
- **Hard caps:** `maxTurns` per agent, and automatic compaction of long contexts.
- **Caching:** prefix caching makes re-reads cheap, so a long stable prefix costs little. Each new token written to it, and each output token, costs much more.

Subscription plan limits are not published as a token formula. Model tier clearly matters: Opus consumes the allowance faster than Sonnet, and Sonnet faster than Haiku. This ADR uses API list prices as the best available proxy for relative cost and labels every derived figure as an estimate.

## Options

### Metric

- **M1. Keep summed totals and only raise the limits.** Simple, but the verdict still treats a cache read like an output token, and a run that writes a lot looks the same as one that re-reads a lot.
- **M2. New tokens only:** input + cache writes + output, the way task budgets count.
  - Pros: model-agnostic, needs no price table, matches the platform's own budget concept.
  - Cons: it ignores the price gap between models and between output and cache writes.
- **M3. Estimated cost:** each token type weighted by its multiplier and by the model's price, from a dated price table.
  - Pros: tracks the real cost and the plan allowance most closely.
  - Cons: needs a price table to maintain, and the figure is an estimate.
- **M2 + M3 (chosen):** report both. Budgets may set either one. New tokens give a stable, price-free signal, and the cost estimate shows where money and allowance go.

### Coordinator budget

- **K1. Absolute average context, the current approach.** It fails on the harness floor, which depends on the user's setup (MCP servers, `CLAUDE.md`, memory) and not on the plugin.
- **K2. Steps plus context above the session baseline (chosen).**
  - The baseline is the context of the coordinator's first step.
  - The budget caps the number of coordinator steps and the growth above the baseline.
  - Both measure what the skill controls.

### Calibration

- **C1. Hand-set limits, the current approach.** Fast, but already wrong once.
- **C2. Limits from measured runs (chosen).**
  - Run fixed scenarios at least three times each.
  - Set each limit at the 75th percentile plus a margin.
  - Record the runs (date, model, scenario, figures) next to the limits, so anyone can re-measure.

### Approval gate

- **G1. Strict, no exceptions.** Always stop after the plan. Safe, but unattended runs (a session started by another session, CI) can never proceed, which invites the improvisation seen in the test.
- **G2. Auto-approve small tasks** (for example a single Work Unit). Convenient, but "small" is a judgment call, and it brings back the inference that failed.
- **G3. Strict by default, with explicit pre-approval only (chosen).**
  - The coordinator may skip the stop only when the invocation carries an explicit marker: `--approved`, or a line starting `Approved plan:` in the arguments.
  - Even then it prints the plan and states that it proceeds under pre-approval.
  - It never infers approval from imperative wording, urgency, or the absence of a human.

### Live enforcement

- **L1. After-the-fact verdicts only.** This is what exists today.
- **L2. A watch command (chosen, optional increment).**
  - `telemetry.mjs watch` follows a running session's transcripts.
  - It prints a line at each threshold and a final `OVER_BUDGET` line.
  - Stopping stays a human or harness action: a plugin cannot stop a session.

## Decision

### 1. Metrics in `/telemetry`

For every run (coordinator and each subagent), `/telemetry` reports:

- `newTokens`, as defined in the Context section;
- `cacheReadTokens`;
- `estimatedCostUsd`, labeled as an estimate in both the JSON and the report;
- the price table entry it used.

The price table lives in `src/skills/telemetry/pricing.json`, inside the skill, so every bundle ships it with `telemetry.mjs`. Each model has its input and output prices and its cache-read and cache-write multipliers, and the table carries `asOf` and `source` fields. If a model is missing from the table, `estimatedCostUsd` is `null` and the model is listed in `unpricedModels`: it is never guessed. One unpriced run makes the session total `null` too, never a partial sum.

For the coordinator, `/telemetry` also reports `baselineContextTokens` (the first step's context) and `peakOverheadTokens` (the highest context minus the baseline).

### 2. Budget schema (version 2)

Budgets in `src/roles.json` and in `.agents/roles.json` accept:

- per role: `maxSteps`, `maxNewTokens`, `maxEstimatedCostUsd`;
- for the coordinator: `maxSteps`, `maxNewTokens`, `maxEstimatedCostUsd`, `maxOverheadAboveBaselineTokens`.

The old keys behave as follows:

- `maxTotalTokens` and `maxAvgContextTokens` are still read for one release. The report then shows a deprecation note, and their verdict counts only as a warning.
- After that release, they are a configuration error, exit `2`.
- Unknown keys are a configuration error, as they are today.

The verdicts are:

- `WITHIN_BUDGET` and `OVER_BUDGET`, each breach listing the metric, the limit and the observed value;
- `NO_BUDGET`;
- `UNVERIFIED_BY_HARNESS`, unchanged;
- `UNPRICED`, when a cost budget is set but the model has no price.

### 3. Calibrated defaults

- The defaults in `src/roles.json` come from measured runs of fixed scenarios, each repeated at least three times:
  - explore only;
  - one implementer and one reviewer;
  - two implementers in one wave and one reviewer;
  - a `/security-audit` facts run.
- Each limit is the 75th percentile plus 25%.
- The runs and the resulting limits are recorded in `docs/budgets.md`, with dates, models and the command used to measure them.
- Until that calibration lands, the coordinator's `maxAvgContextTokens` is removed, since its result is known to be wrong. The scout and auditor budgets stay as they are.
- **Update (increment 3):** the first calibration used fewer runs than planned: one run of each Claude bundle scenario plus a real two-increment build that supplied 19 implementer runs. Running every scenario three times would spend a subscription quota for little extra signal. The limits backed by fewer than five runs are marked preliminary in `docs/budgets.md`, and cost limits stay unset until runs on the declared models exist.

### 4. Approval gate in `/orchestrator`

`SKILL.md` and the plan template state the rule from option G3:

- **Default:** present the plan, ask for approval, and stop.
- **Pre-approval:** proceed without stopping only when the invocation contains `--approved` or a line starting `Approved plan:`.
  - Print the plan anyway.
  - Say in one line that the run proceeds under pre-approval.
- **Never infer approval:** an imperative brief, a session with no human present, or "use the workflow as prescribed" is not approval.
- **Without approval:** if the run cannot stop and wait, for example a non-interactive session, end with the plan and the question. Do not proceed.

### 5. Coordinator step economy

Each coordinator step re-reads the whole session context, so the skill adds these rules:

- Batch independent tool calls into one message.
- Launch all subagents of a wave in one message.
- Do not poll a running subagent: wait for its notification.
- Read only the line ranges that are needed.
- Run deterministic checks with filtered output, which is already a rule.

A target number of coordinator steps per wave goes into `docs/budgets.md` after calibration.

### 6. Honest token figures

A coordinator report shows token figures only in two forms:

- quoted from a `/telemetry` run;
- labeled as partial figures reported by the harness, for example "harness-reported, partial".

It never presents them as totals.

### 7. Documentation drift

Every mention of `adapters/presets.json` as the place for budgets is changed to `src/roles.json` (for a bundle, its `roles.json`).

## Consequences

- **Verdicts become meaningful:**
  - a run reports `OVER_BUDGET` only when it used more than measured runs of the same kind;
  - cost-heavy behavior (many coordinator steps, large outputs, frequent cache writes) shows up even when the total token count looks normal.
- **There is a price table to maintain.** A stale entry only makes the estimate stale, never a verdict silently wrong: the `asOf` date is printed next to every estimate.
- **Unattended runs need an explicit marker.** A session started by another session must carry `--approved` or `Approved plan:` to implement without a human. This is deliberate.
- **Calibration costs real runs.** About a dozen runs, each estimated at $0.30–$1.50 at API list prices.
- **Not enforced live.** `watch` reports, and a person or the harness decides whether to stop.
- **Antigravity:**
  - it has no `maxTurns` and no per-plugin budget enforcement, so its verdicts remain `UNVERIFIED_BY_HARNESS` where the transcript lacks counters;
  - its preset has no `midTier`;
  - both are noted, and neither changes here.

## Implementation plan

Each increment is its own PR to `develop`, in this order.

1. **Metrics and schema v2 in `/telemetry`:**
   - `newTokens`, `estimatedCostUsd`, `src/skills/telemetry/pricing.json`, the coordinator baseline and overhead;
   - schema v2 with the deprecation path;
   - the `SKILL.md` updates for `/telemetry` and `/security-audit`, including the documentation drift;
   - remove the coordinator's `maxAvgContextTokens`;
   - tests for every edge case: an unpriced model, `<synthetic>` messages, a missing first step, deprecated keys, unknown keys.
2. **`/orchestrator` approval gate, step economy and honest figures:** the `SKILL.md`, template and reference changes from decisions 4–6.
3. **Calibration:**
   - run the four scenarios at least three times each with the Claude bundle;
   - write `docs/budgets.md`;
   - set the defaults in `src/roles.json`.
4. **Optional: `telemetry.mjs watch`**, with thresholds and a final verdict line, documented as advisory.

## Acceptance criteria

- `/telemetry report` on the three sessions in the Context section prints `newTokens` and `estimatedCostUsd` per run, matching the table within rounding, and no longer reports `OVER_BUDGET` for the coordinator from the 60k context rule.
- A budget with an unknown key, or with a deprecated key after the deprecation release, exits `2`.
- An `/orchestrator` run without `--approved` or `Approved plan:` stops after the plan, including when started by another session. With the marker, it prints the plan, states the pre-approval, and proceeds.
- Coordinator reports contain no token figure that is neither quoted from `/telemetry` nor labeled as partial.
- `docs/budgets.md` lists every measured run behind each default limit.
