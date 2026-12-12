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
| security-auditor | 2 | 33,956 | 37,981 | 50,000 | 5 | 5.5 | 7 | preliminary |

The coordinator limits sit between the single-task runs (9 to 14 steps) and the two-increment build (191 steps). A session that runs several increments is expected to exceed them: that is the signal to start a new session per increment, since every coordinator step re-reads the whole session context.

The proofstack roles (`lawgiver`, `worker-lite`, `formal-auditor`) have no budget yet: no run was measured.

## Coordinator steps per wave

Target: **about 6 coordinator steps per wave**, plus the planning steps. The single-task runs used 9 steps for one exploration wave and 12 for an implementation wave plus a review wave. The two-increment build averaged about 30 steps per wave.

## Recalibrating

1. Run the scenario with the Claude bundle and a pre-approved plan (`--approved`).
2. Measure the session with the command above and add each run to the tables.
3. Recompute the 75th percentile plus 25% and update `src/roles.json` and this page in the same change.
