# Workflows & Subagent Roles

Bibman Orchestrator provides composable workflows: **`/orchestrator`** for wave-based parallel execution, **`/proofstack`** for formal-first immutable contracts and zero-token verification gates, **`/security-audit`** for zero-token pre-scanning and 4-proof adversarial security auditing, and **`/telemetry`** for zero-dependency model visibility and token consumption telemetry.

For ready-to-adapt requests by project type, see [starter-prompts.md](starter-prompts.md).

---

## 1. `/orchestrator` — Wave-Based Parallel Execution

Turns complex, multi-file engineering tasks into dependency-ordered waves with disjoint `Owned Files`, optional Git worktree isolation, a mandatory Phase 2 approval gate (skipped only when the invocation carries `--approved` or an `Approved plan:` line, which the plan then states), and independent verification (deterministic checks run by the coordinator plus a `reviewer`, with delta re-review after remediation).

```text
Request ─▶ [Phase 1: Parallel Explore] ─▶ [Phase 2: Contracts & Waves + Approval Gate]
        ─▶ [Phase 3: Wave Execution]   ─▶ [Phase 4: Independent Verify & Review]
```

- Entry point: [src/skills/orchestrator/SKILL.md](../src/skills/orchestrator/SKILL.md)
- Coordination & worktree rules: [coordination-patterns.md](../src/skills/orchestrator/references/coordination-patterns.md)
- Delegation brief schemas: [delegation-templates.md](../src/skills/orchestrator/references/delegation-templates.md)
- Phase-gate checklist & severity rubric: [verification-checklist.md](../src/skills/orchestrator/references/verification-checklist.md)

---

## 2. `/proofstack` — Immutable `LAWS`, Deterministic Gate & Formal Audit

Inspired by **Bend 2** (`LAWS`/`PROOF` immutability and low-inference specs) and **`pstack`** (task playbooks, anti-slop hygiene, and evidence-backed *"Prove It Works"* gates), `/proofstack` lets a High-Tier role lock specifications before delegating implementation to Low-Tier workers:

```text
[High-Tier: lawgiver]
   ├── Selects Playbook (`feature`, `bugfix`, `refactor`, `arena`)
   ├── Writes immutable `lawFiles` & freezes SHA-256 manifest (`gate.mjs init-laws`)
   └── Drafts Low-Inference Work Packet (disjoint `ownedFiles`)
          │
          ▼
[Low-Tier: worker-lite] (max 3 closed-loop cycles)
   └── Edits ONLY `ownedFiles` ─▶ [0-Token Gate: `gate.mjs verify`]
                                    ├── Shield 1: `lawsIntegrity` (SHA-256 unchanged)
                                    ├── Shield 2: `ownership` (`git status` strictly in `ownedFiles`)
                                    ├── Shield 3: `antiCheat` (no `@ts-ignore`, `as any`, `unsafe`, `.skip`, `TODO`, over-budget diff)
                                    └── Shield 4: `commands` (typecheck, lint, tests) ─▶ `.proof.json`
          │
          ▼
[High-Tier Read-Only: formal-auditor]
   ├── Runs `gate.mjs check-receipt` (cryptographic `workspaceFingerprint` freshness)
   └── Audits diff & laws for vacuous proofs, over-mocking, security, and slop ─▶ SEALED / REJECTED
```

### Playbooks & References
- Entry point: [src/skills/proofstack/SKILL.md](../src/skills/proofstack/SKILL.md)
- Playbooks: [feature.md](../src/skills/proofstack/playbooks/feature.md), [bugfix.md](../src/skills/proofstack/playbooks/bugfix.md), [refactor.md](../src/skills/proofstack/playbooks/refactor.md), [arena.md](../src/skills/proofstack/playbooks/arena.md)
- CLI & receipt spec: [protocol-v1.md](../src/skills/proofstack/references/protocol-v1.md)
- Writing non-vacuous specs: [bend-laws-guide.md](../src/skills/proofstack/references/bend-laws-guide.md)
- Packet & report templates: [work-packet-templates.md](../src/skills/proofstack/references/work-packet-templates.md)
- Harness & model tier mapping: [harness-adapters.md](../src/skills/proofstack/references/harness-adapters.md)

---

## 3. Composing `/orchestrator` + `/proofstack` (Law-Guided Waves)

On large tasks spanning multiple modules, `/orchestrator` activates **Law-Guided Waves**:
1. **Phase 2:** `lawgiver` freezes per-wave `.laws.json` manifests alongside interface contracts and disjoint `ownedFiles`.
2. **Phase 3:** Each Work Unit runs inside `worker-lite`, bounded by `gate.mjs verify --laws <manifest>` (max 3 attempts).
3. **Phase 4:** `formal-auditor` validates cryptographic receipt freshness via `check-receipt` alongside the deterministic checks and `reviewer`.

---

## 4. `/security-audit` — Zero-Token Pre-Scan & Adversarial Disproof

Runs **100% read-only** across full repositories or `--diff <baseRef>` branches to uncover design gaps, protocol/state-machine bypasses, injections, permission flaws, secret/workstation-path leaks, and GitHub Actions workflow hazards — filtering every hypothesis through a strict **4-Proof Adversarial Disproof Gate** before emitting `Confirmed Findings` and optional approval-gated `/proofstack` `bugfix` blueprints:

```text
[Phase 1: 0-Token Pre-Scan (`audit-scan.mjs scan`)] ─▶ [Phase 2: Parallel Domain Sweeps (`security-scout`)]
       ─▶ [Phase 3: 4-Proof Disproof Gate (`security-auditor`)] ─▶ [Phase 4: Audit Report + Blueprints]
       ─▶ [Optional Approval Gate ─▶ `/proofstack bugfix` or Law-Guided Waves]
```

- Entry point: [src/skills/security-audit/SKILL.md](../src/skills/security-audit/SKILL.md)
- Zero-dependency pre-scanner & blueprint CLI: [src/skills/security-audit/scripts/audit-scan.mjs](../src/skills/security-audit/scripts/audit-scan.mjs)
- Threat domains & 4-proof rubric: [threat-vectors-and-disproof.md](../src/skills/security-audit/references/threat-vectors-and-disproof.md)
- Briefs, report schema & Proofstack bridge: [report-and-proofstack-bridge.md](../src/skills/security-audit/references/report-and-proofstack-bridge.md)

---

## 5. `/telemetry` — Model Visibility & Token Consumption

Separates **declared preset/agent configuration** from **observed transcript execution** (`MATCH`, `INHERITED_RESOLVED`, `OVERRIDE_OR_DRIFT`, `UNVERIFIED_BY_HARNESS`) and distinguishes **progressive offline prompt overhead** (`L0`–`L4` + excluded zero-token scripts) from **actual session token counters** (`Antigravity`, `Claude Code`, `Codex`, `Gemini CLI`), redacting workstation home paths (`<HOME>/...`) automatically.

- Entry point: [src/skills/telemetry/SKILL.md](../src/skills/telemetry/SKILL.md)
- Zero-dependency CLI: [src/skills/telemetry/scripts/telemetry.mjs](../src/skills/telemetry/scripts/telemetry.mjs)
- Schema & progressive-layer reference: [transcript-schemas.md](../src/skills/telemetry/references/transcript-schemas.md)

---

## 6. Subagent Role Roster

| Role | Skill | Tier | Scope & Responsibility | Definition |
| :--- | :--- | :--- | :--- | :--- |
| `explorer` | `/orchestrator` | `readOnly` | Maps callers, conventions, tests, and risks | [src/roles/explorer.md](../src/roles/explorer.md) |
| `implementer` | `/orchestrator` | `midTier` | Implements one scoped Work Unit inside `Owned Files` | [src/roles/implementer.md](../src/roles/implementer.md) |
| `reviewer` | `/orchestrator` | `midTier` | Read-only diff, contract, and security audit (escalated to `highTier` per launch for security-sensitive diffs) | [src/roles/reviewer.md](../src/roles/reviewer.md) |
| `verifier` | `/orchestrator` | `readOnly` | Optional: executes build, lint, typecheck, and tests when the coordinator cannot run them directly | [src/roles/verifier.md](../src/roles/verifier.md) |
| `lawgiver` | `/proofstack` | `highTier` | Authors `lawFiles`, freezes `.laws.json`, writes packets | [src/roles/lawgiver.md](../src/roles/lawgiver.md) |
| `worker-lite` | `/proofstack` | `lowTier` | Edits `ownedFiles` only; loops against `verify` (max 3) | [src/roles/worker-lite.md](../src/roles/worker-lite.md) |
| `formal-auditor` | `/proofstack` | `highTier` | Read-only `check-receipt` + semantic proof audit | [src/roles/formal-auditor.md](../src/roles/formal-auditor.md) |
| `security-scout` | `/security-audit` | `readOnly` | Read-only surface & threat-vector mapping with `path:line` | [src/roles/security-scout.md](../src/roles/security-scout.md) |
| `security-auditor` | `/security-audit` | `highTier` | Read-only 4-proof adversarial disproof verifier | [src/roles/security-auditor.md](../src/roles/security-auditor.md) |
