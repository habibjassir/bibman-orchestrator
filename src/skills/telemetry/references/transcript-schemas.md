# Transcript Schemas & Progressive Overhead Reference

Reference specification for `skills/telemetry/scripts/telemetry.mjs`.

---

## 1. Supported Local Transcript Schemas

`telemetry.mjs` auto-detects the harness schema per file without network calls or external packages:

| Harness | Typical Path (Redacted) | Model Fields Extracted | Token Fields Extracted | Subagent Tree Resolution |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity** | `<HOME>/.gemini/antigravity/brain/<conv-id>/.system_generated/logs/transcript.jsonl` | `PLANNER_RESPONSE.model` + `invoke_subagent` (`TypeName`, `Role`, `Model`) | `input_tokens`, `cache_read_tokens`, `output_tokens`, `thinking_tokens` | Follows returned child `conversationId` inside sibling `<brain>/<child-id>/.system_generated/logs/transcript.jsonl` |
| **Claude Code** | `<HOME>/.claude/projects/<slug>/<session>.jsonl` | `message.model` + `Agent`/`Task` (`subagent_type`, `model`) | `usage.input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`, `output_tokens` (deduplicated by `message.id`) | Reads `<session>/subagents/agent-<agentId>.jsonl`, paired to each `Agent`/`Task` launch by `agent-<agentId>.meta.json` `toolUseId` or by the launch result's `toolUseResult.agentId`; ignores `<synthetic>` messages |
| **Codex CLI** | `<HOME>/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` | `turn_context.payload.model` | `event_msg` (`token_count`): `input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens` | Single-session rollout stream |
| **Gemini CLI** | `<HOME>/.gemini/tmp/<hash>/chats/session-*.json` | `messages[].model` | `messages[].tokens`: `input`, `cached`, `output`, `thoughts` | Single-session JSON chat |

---

## 2. Model Reconciliation Statuses

| Status | Meaning |
| :--- | :--- |
| `MATCH` | Observed model matches the declared concrete model or tier family alias (`opus`, `sonnet`, `haiku`, `flash`, `flash_lite`, `pro`). |
| `INHERITED_RESOLVED` | Role or coordinator declared `model: inherit`, and the transcript revealed the concrete session model executed. |
| `OVERRIDE_OR_DRIFT` | Observed model differs from the declared non-`inherit` preset/role configuration. |
| `UNVERIFIED_BY_HARNESS` | No transcript was supplied or the harness transcript omitted model identifiers. |

---

## 3. Progressive-Disclosure Offline Layers (`L0`–`L4`)

| Layer | Files Included | Context Behavior |
| :--- | :--- | :--- |
| `L0_catalogFrontmatter` | `name` + `description` in `skills/*/SKILL.md` | Always present in system skill catalog on every turn |
| `L1_skillBodies` | Markdown body of `skills/*/SKILL.md` | Loaded into main thread only when the skill is invoked |
| `L2_onDemandReferences` | `references/**/*.md` and `playbooks/**/*.md` | Loaded only when explicitly read during a phase |
| `L3_subagentPrompts` | `agents/*.md` or `.claude/agents/*.md` | Loaded inside isolated subagent windows (keeps main High-Tier window lean) |
| `L4_gateArtifacts` | `.proofstack/*.laws.json` and `.proofstack/*.proof.json` | Structured JSON receipts produced by zero-token gate scripts |
| `zeroTokenScripts` | `skills/*/scripts/*.mjs` (and `.ts` engines) | Executed via shell (`0` prompt tokens unless opened for editing) |
