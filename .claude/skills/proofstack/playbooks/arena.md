# Playbook: Arena (Competing Low-Tier Implementations)

Use when multiple valid designs exist for an algorithm, parser, state machine, or performance-sensitive unit and you want low-cost competition filtered by a deterministic gate.

---

## Goal
Spawn two or more isolated `Low-Tier` workers against the **exact same frozen `.laws.json`**, eliminate failing candidates deterministically at zero High-Tier token cost, and let `formal-auditor` crown the cleanest winner.

## Steps

### 1. Freeze Shared Arena Laws (`High-Tier` / `lawgiver`)
1. Author thorough `lawFiles` covering correctness, edge cases, and any performance or complexity assertions.
2. Freeze `.proofstack/<taskId>.laws.json` via `gate.mjs init-laws`.
3. Prepare one identical **Low-Inference Work Packet** (or parameterized variations if comparing two explicit strategies).

### 2. Isolated Competing Runs (`Low-Tier` / `worker-lite` x 2+)
1. Launch Candidate A and Candidate B in **isolated workspaces** (e.g. separate git worktrees or branches) checked out from the same base commit containing `.proofstack/<taskId>.laws.json` and `lawFiles`.
2. Each candidate implements `ownedFiles` independently and runs `gate.mjs verify --laws .proofstack/<taskId>.laws.json` (max 3 cycles).
3. **Deterministic Filter:** Discard any candidate whose receipt is not `ALL_LAWS_HOLD` without spending High-Tier audit tokens on it.

### 3. Blind Comparative Audit (`High-Tier` / `formal-auditor`)
1. For every surviving candidate, run `gate.mjs check-receipt` inside its isolated workspace to confirm `VALID`.
2. Compare surviving diffs blindly on:
   - Simplicity, clarity, and minimal diff footprint (`diffLines`).
   - Absence of fragile assumptions, hidden allocations, or vacuous compliance.
   - Readability and adherence to repository conventions.
3. Select the winning branch/worktree, merge into the integration branch, re-run `gate.mjs verify` on the integrated workspace, confirm `check-receipt`, and clean up losing worktrees.
