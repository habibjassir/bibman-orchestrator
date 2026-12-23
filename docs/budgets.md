# Default budgets

The default run budgets in `src/roles.json` come from measured runs ([ADR 002](decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md), decision 3). This page lists every run behind each limit and how the limits were derived.

## Status: preliminary

The ADR asked for four fixed scenarios, each run at least three times. This calibration uses fewer runs:

- one run of each Claude bundle scenario: explore only, one implementer plus one reviewer, and a `/security-audit` run;
- one real two-increment build in another repository (about 6 waves), which gives 19 implementer-like runs, 3 reviews and 2 verifications.

We chose this because the runs spend a subscription quota, and the real build already covers implementer waves of every size, including several implementers per wave. The "two implementers and one reviewer" scenario was not run on its own.

Limits backed by fewer than five runs are marked *preliminary* below. They are recalibrated when more runs exist. A budget breach is a report verdict (`OVER_BUDGET`), never a hard stop, so a tight preliminary limit costs a warning, not a failed run.

## Method

- **Measured with:** `node src/skills/telemetry/scripts/telemetry.mjs report --transcript <session>.jsonl`, on the coordinator transcript of each session. Subagent runs are found and paired automatically.
- **Metrics:** `maxSteps` and `maxNewTokens` per role, plus `maxOverheadAboveBaselineTokens` for the coordinator. New tokens are input + cache writes + output + thinking; cache re-reads are left out.
- **Limit:** the 75th percentile of the measured runs (linear interpolation) plus 25%, rounded up to a whole step and to the next 5,000 tokens.
- **No cost limits yet:** `maxEstimatedCostUsd` is left unset. In the real build every subagent ran on Opus (see below), so its costs do not match the Sonnet roles. Steps and new tokens change much less between models.
- **Date and models:** runs from 2026-12-11. Coordinator: `claude-opus-5-5`. Roles: `claude-sonnet-5-5` (explorer, implementer, reviewer, verifier, security-scout) and `claude-opus-5-5` (security-auditor, `inherit`).

The real build ran with an older plugin build whose agents declared the wrong tool names, so its implementers fell back to `general-purpose` agents on Opus. Their steps and new tokens still describe the work of each role; their cost does not.

## Measured runs

### Calibration runs (Claude bundle, development build)

| Scenario | Run | Model | Steps | New tokens | Est. cost |
|---|---|---|---|---|---|
| Explore only | coordinator | Opus | 9 | 55,693 | $0.51 |
| | explorer (transcript pairing) | Sonnet | 5 | 30,744 | $0.11 |
| | explorer (budget verdict) | Sonnet | 5 | 31,207 | $0.12 |
| 1 implementer + reviewer | coordinator | Opus | 12 | 47,944 | $0.51 |
| | implementer (add tests) | Sonnet | 3 | 25,191 | $0.09 |
| | reviewer | Sonnet | 3 | 18,808 | $0.06 |
| `/security-audit` on one 2,000-line script | coordinator | Opus | 14 | 69,489 | $0.76 |
| | security-scout (parsing) | Sonnet | 4 | 29,254 | $0.10 |
| | security-scout (CLI and output) | Sonnet | 6 | 28,240 | $0.11 |
| | security-auditor (group 1) | Opus | 4 | 25,905 | $0.18 |
| | security-auditor (group 2) | Opus | 6 | 42,006 | $0.30 |

Coordinator overhead above its baseline context (about 75,000 tokens): 16,036 (explore), 19,526 (implementer), 35,198 (security audit).

### Real two-increment build

Coordinator: 191 steps, 1,611,506 new tokens, overhead 374,462 above a baseline of 77,320.

| Role (as launched) | Steps | New tokens |
|---|---|---|
| implementer units (19) | 7, 15, 18, 10, 16, 15, 4, 19, 14, 4, 8, 31, 19, 25, 26, 10, 19, 7, 40 | 92,224; 108,515; 180,638; 87,208; 117,765; 107,094; 49,879; 70,270; 79,948; 76,252; 117,856; 134,530; 92,441; 126,614; 116,855; 86,375; 131,489; 49,389; 153,513 |
| reviewer (3) | 28, 19, 17 | 149,362; 79,890; 123,783 |
| verifier (2) | 23, 21 | 63,822; 51,410 |

The implementer rows include two remediation units that fixed review findings.

## Resulting limits

| Budget | Runs | Median new | p75 new | `maxNewTokens` | Median steps | p75 steps | `maxSteps` | Note |
|---|---|---|---|---|---|---|---|---|
| coordinator | 4 | 62,591 | 454,993 | 570,000 | 13 | 58 | 73 | preliminary; `maxOverheadAboveBaselineTokens` 155,000 (p75 120,014) |
| implementer | 20 | 99,768 | 120,046 | 155,000 | 15 | 19 | 24 | |
| reviewer | 4 | 101,837 | 130,178 | 165,000 | 18 | 21 | 27 | preliminary |
| verifier | 2 | 57,616 | 60,719 | 80,000 | 22 | 22.5 | 29 | preliminary |
| explorer | 2 | 30,976 | 31,091 | 40,000 | 5 | 5 | 7 | preliminary |
| security-scout | 2 | 28,747 | 29,001 | 40,000 | 5 | 5.5 | 7 | preliminary |
| security-auditor | 3 | 42,006 | 50,414 | 65,000 | 4 | 5 | 7 | preliminary; recalibrated after a third run (2026-12-12) |
| lawgiver | 1 | 72,181 | 72,181 | 95,000 | 14 | 14 | 18 | preliminary, one run |
| worker-lite | 1 | 34,180 | 34,180 | 45,000 | 4 | 4 | 5 | preliminary, one run that passed on the first attempt |
| formal-auditor | 1 | 34,191 | 34,191 | 45,000 | 4 | 4 | 5 | preliminary, one run |

The coordinator limits sit between the single-task runs (9 to 14 steps) and the two-increment build (191 steps). A session that runs several increments is expected to exceed them: that is the signal to start a new session per increment, since every coordinator step re-reads the whole session context.

The proofstack limits come from one `/proofstack` run (2026-12-12, below). A `worker-lite` that needs its second or third gate attempt will pass 5 steps: that is expected, and a breach is a report verdict, not a stop.

## Coordinator steps per wave

Target: **about 6 coordinator steps per wave**, plus the planning steps. The single-task runs used 9 steps for one exploration wave and 12 for an implementation wave plus a review wave. The two-increment build averaged about 30 steps per wave.

## Re-measure after ADR 003

[ADR 003](decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md) limits the coordinator to planning, briefs, zero-token scripts and one check per wave. It also adds a doctor preflight, the `ship.mjs` script, and a guard hook in the Claude bundle. The same task (one implementer adds three tests, one reviewer checks them) was run three times on 2026-12-11 and 2026-12-12, each with a development build of the Claude bundle:

| Build | Coordinator steps | Coordinator steps by activity | Coordinator new tokens | Coordinator est. cost | Run est. cost | Scope warnings |
|---|---|---|---|---|---|---|
| Before ADR 003 | 12 | delegation 2, command 4, bookkeeping 3, answer 3 | 47,944 | $0.51 | $0.66 | 4 commands (doctor preflight missing) |
| Increment 2 (scope, preflight) | 10 | delegation 2, engine 1, bookkeeping 4, answer 3 | 60,292 | $0.56 | $0.71 | 1 git call (`git status` inside the check) |
| Increments 2–4, plus a local commit through `ship.mjs` | 12 | delegation 2, engine 4, bookkeeping 3, answer 3 | 53,532 | $0.58 | $0.72 | 1 command (the allowed check) |

The implementer and reviewer runs barely changed (Sonnet, 23–25k and 19–20k new tokens). In the last run:
- the guard hook started with the preflight and ended with `--end-run`;
- the commit went through `ship.mjs`;
- the coordinator made no edits and typed no git.

What this shows, and what it does not:

- **On a one-file task, the rules cost a little more than they save.** The coordinator now reads a template and the doctor output, and it runs the preflight, the ship step and the end of the run as separate steps. Those three are `engine` work at zero tokens of their own, but each step still re-reads the context.
- **The largest coordinator cost is now the harness's own bookkeeping:** 29–41k new tokens per run for the task list and turn wrap-up, which the skills do not control.
- **The savings ADR 003 targets are in long runs.** In the two-increment build, 118 coordinator steps were git (62), other commands (54) and edits (2), and each re-read about 288k tokens. Those are now delegated, run through `ship.mjs`, or blocked by the hook. No long run has been measured with the new rules yet.
- **The coordinator limits stay as they are** (73 steps, 570k new tokens, 155k overhead). All three runs are well within them, and a single small task gives no reason to move a limit set by a long build. They are recalibrated after the next measured multi-wave run.

### First multi-wave run under ADR 003 (2026-12-12)

A two-wave task on a development build: `--version` flags for two scripts, then their docs.
- **Wave 1:** two implementers in parallel worktrees, merged with `ship.mjs merge-worktree`.
- **Wave 2:** one docs implementer.
- **Then:** one reviewer, a local commit, a push to a local test remote, and a dry-run PR.

| Run | Model | Steps | New tokens | Est. cost |
|---|---|---|---|---|
| coordinator | Opus | 28 | 101,956 | $1.49 |
| implementer WU-1 (first attempt, wrong worktree base) | Sonnet | 5 | 19,434 | $0.07 |
| implementer WU-2 (first attempt, wrong worktree base) | Sonnet | 8 | 34,233 | $0.14 |
| implementer WU-1 (retry) | Sonnet | 6 | 20,701 | $0.09 |
| implementer WU-2 (retry) | Sonnet | 6 | 24,993 | $0.11 |
| implementer WU-3 (docs) | Sonnet | 5 | 15,139 | $0.06 |
| reviewer | Sonnet | 3 | 25,983 | $0.08 |
| **Total** | | | 242,439 | **$2.03** |

- **Coordinator:**
  - its overhead above the baseline context was 54,946 tokens;
  - its steps by activity: delegation 5, commands 4, engine 3, reads 2, bookkeeping 4, answers 10;
  - its scope warnings: 5 commands, nothing else;
  - all roles ran on Sonnet, and the reviewer approved with 4 Low findings, with no fix round.
- **Compared with the two-increment build before ADR 003**, which took 191 coordinator steps and about $49 for about six waves, this is about 14 coordinator steps per wave, against about 30.
- **Two of the six subagent runs (about $0.20) were lost** because Claude Code creates subagent worktrees from the default branch. The skill now asks worktree briefs to sync with the run's branch first.
- **The coordinator limits stay:** 28 of 73 steps, 102k of 570k new tokens, and 55k of 155k overhead. One multi-wave run is not enough to move them; with a second one, the 75th percentile becomes meaningful.

### `/security-audit` and `/proofstack` under ADR 003 (2026-12-12)

Each workflow skill was run once on a development build after ADR 003:

| Run | Model | Steps | New tokens | Est. cost |
|---|---|---|---|---|
| `/security-audit` of `ship.mjs` (`--mode facts`): coordinator | Opus | 12 | 54,852 | $0.61 |
| security-auditor (closed-bundle judge, one round) | Opus | 3 | 58,821 | $0.38 |
| `/proofstack` refactor of `ship.mjs`: coordinator | Opus | 13 | 63,678 | $0.69 |
| lawgiver (10 laws, `init-laws`) | Opus | 14 | 72,181 | $0.73 |
| worker-lite (`verify` passed on the first attempt) | Haiku | 4 | 34,180 | unpriced |
| formal-auditor (receipt `VALID`, `SEALED`) | Opus | 4 | 34,191 | $0.24 |

The audit ran its doctor preflight, `audit-scan.mjs` preflight, bundle and `validate-verdicts`, and ended `CLEAN`. The proofstack run made every call the skill expects (doctor, `gate.mjs verify`, `check-receipt`). Haiku has no price in `pricing.json` (see its notes), so the proofstack total is reported as unpriced; with Haiku's input and output list prices it would add about one cent.

### Antigravity runs under ADR 005 (2026-12-14)

Four live runs on the Antigravity bundle (`develop` `557e104`) against a small Node test repository, measured with `telemetry.mjs report`:

| Scenario | Run | Model | Steps | New tokens | Baseline / Overhead | Budget |
|---|---|---|---|---|---|---|
| `O3+M1` (1 implementer + explorer + reviewer + `repo-map.mjs`) | coordinator | `gemini-4-hydrogen-tiered-xhigh` | 13 | 117,674 | 17,510 / 32,528 | `WITHIN_BUDGET` |
| | explorer | `gemini-3.5-flash-lite` | 6 | 26,152 | — | `WITHIN_BUDGET` |
| | implementer | `gemini-4-hydrogen-tiered-xhigh` | 5 | 28,463 | — | `WITHIN_BUDGET` |
| | reviewer (`APPROVE`) | `gemini-4-hydrogen-tiered-xhigh` | 7 | 32,584 | — | `WITHIN_BUDGET` |
| `O4+O6` (2 parallel implementers + explorer + reviewer + `ship.mjs`) | coordinator | `gemini-4-hydrogen-tiered-high` | 20 | 90,740 | 17,654 / 28,479 | `WITHIN_BUDGET` |
| | explorer | `gemini-3.5-flash-lite` | 10 | 38,485 | — | `OVER_BUDGET` (`steps 10 > 7`) |
| | implementer WU-1 | `gemini-4-hydrogen-tiered-high` | 5 | 24,656 | — | `WITHIN_BUDGET` |
| | implementer WU-2 | `gemini-4-hydrogen-tiered-high` | 5 | 23,821 | — | `WITHIN_BUDGET` |
| | reviewer | `gemini-4-hydrogen-tiered-high` | 5 | 24,537 | — | `WITHIN_BUDGET` |
| `S1` (`/security-audit --mode facts`) | coordinator | `gemini-4-hydrogen-tiered-high` | 16 | 85,786 | 18,510 / 27,892 | `WITHIN_BUDGET` |
| | security-auditor (`FINDINGS_CONFIRMED`) | `gemini-4-hydrogen-tiered-high` | 2 | 18,215 | — | `WITHIN_BUDGET` |
| `P1` (`/proofstack refactor`, `SEALED`) | coordinator | `gemini-4-hydrogen-tiered-xhigh` | 25 | 134,430 | 17,570 / 86,973 | `WITHIN_BUDGET` |
| | lawgiver (8 laws, `init-laws`) | `gemini-4-hydrogen-tiered-xhigh` | 11 | 89,069 | — | `WITHIN_BUDGET` |
| | worker-lite (`verify` 1st attempt) | `gemini-4-hydrogen-tiered-high` | 5 | 25,181 | — | `WITHIN_BUDGET` |
| | formal-auditor (`check-receipt`, `SEALED`) | `gemini-4-hydrogen-tiered-xhigh` | 6 | 52,598 | — | `OVER_BUDGET` (`steps 6 > 5`, `newTokens 52598 > 45000`) |

What this shows:

- **Antigravity coordinator baseline context is about 17.5–18.5k tokens** (against ~75–80k in Claude Code), keeping coordinator overhead well within the 155k limit across all four scenarios.
- **`repo-map.mjs` ran live on both orchestrator runs** (`285 B` map). In `O3+M1`, `explorer` finished in 6 steps / 26,152 new tokens (below the 31k Claude median); in `O4+O6`, `flash_lite` read files one per step (10 steps / 38,485 new tokens), tripping the preliminary 7-step limit.
- **`formal-auditor` slightly exceeded its 1-run preliminary limit** (6 steps / 52.6k against 5 steps / 45k) while completing a full `check-receipt` + diff audit cleanly (`SEALED`).
- **`effort: low` and `omitClaudeMd` do not apply on Antigravity.** Their Claude Code measurements are below.

### Claude Code: effort, instruction file and repo map (2026-12-22)

39 runs on Sonnet 5.5 compared variants of the same read-only agents on identical briefs in a clone of this repository. The variants differed only in the setting under test. Each brief was read from a file, which adds one step to every run, so these runs do not feed the budget limits.

"New tokens" counts each context token once plus the output, so it does not depend on cache shared between runs. Costs are estimates at list prices. Agents without their own effort ran at the session's: `high` in the first set, `medium` in the second.

**First set (25 runs, session effort `high`):**

| Role and variant | Runs | Steps | New tokens | Est. cost | Quality |
|---|---|---|---|---|---|
| explorer, neither setting | 3 | 9.0 | 38,870 | $0.151 | all answers right |
| explorer, `effort: low` | 3 | 6.3 | 27,179 | $0.098 | all answers right |
| explorer, `omitClaudeMd` | 3 | 8.3 | 33,386 | $0.131 | all answers right |
| explorer, both | 3 | 6.3 | 24,861 | $0.094 | all answers right |
| explorer, both and the repo map | 3 | 5.7 | 28,780 | $0.102 | all answers right |
| verifier, neither setting | 2 | 5.0 | 18,946 | $0.064 | verdicts and cause right |
| verifier, `effort: low` | 2 | 3.5 | 17,236 | $0.053 | verdicts right, one wrong cause |
| verifier, `omitClaudeMd` | 2 | 5.0 | 16,439 | $0.059 | verdicts and cause right |
| security-scout, neither setting | 2 | 5.0 | 30,356 | $0.133 | found the `ship.mjs` branch deletion |
| security-scout, both | 2 | 5.0 | 21,536 | $0.081 | missed it |

**Second set (14 runs, session effort `medium`, all with `omitClaudeMd`):**

| Role and variant | Runs | Steps | New tokens | Est. cost | Quality |
|---|---|---|---|---|---|
| explorer, slice not located, no map | 3 | 7.3 | 28,134 | $0.108 | one answer missed the default gate engine |
| explorer, slice not located, with the map | 3 | 6.0 | 25,515 | $0.094 | all answers right |
| verifier, `effort: low` | 3 | 5.3 | 17,583 | $0.061 | one cause not looked up |
| verifier, session effort | 3 | 5.7 | 20,142 | $0.070 | all causes right |
| security-scout, session effort | 2 | 4.5 | 21,031 | $0.077 | missed the `ship.mjs` branch deletion |

What was decided:

- **explorer keeps `effort: low` and `omitClaudeMd`:** 38% less cost with the same answers.
- **verifier runs at the session's effort.** At `low` it explained the failure correctly in 2 of 4 runs with a failing test, against 5 of 5 without it. A wrong cause becomes a wrong fix brief.
- **security-scout runs at `high`.** Only the `high` runs found the branch deletion later fixed in `ship.mjs`. This rests on two runs per variant, and the `high` runs also loaded the instruction file.
- **`omitClaudeMd` stays on the three roles.** It saves about 3,500 tokens of context per run with the instruction file used here. For security-scout it was never measured on its own at `high`.
- **The repo map is written only when a slice cannot be located.** There it cut cost by 13%; when the brief already named the area, it added 9%.

These are small samples: they show a direction, not a precise saving.

## Turn limits

Claude Code's `maxTurns` counts the same unit as a step here: one model response, whatever number of tool calls it makes. The build sets each role's `maxTurns` to twice its `maxSteps`, never under 20 ([ADR 005](decisiones/005-portable-guard-role-models-and-token-controls.md), increment 4). A role that reaches the limit stops without a report, so changing a `maxSteps` here also moves that hard stop.

## Recalibrating

1. Run the scenario with the Claude bundle and a pre-approved plan (`--approved`).
2. Measure the session with the command above and add each run to the tables.
3. Recompute the 75th percentile plus 25% and update `src/roles.json` and this page in the same change.
