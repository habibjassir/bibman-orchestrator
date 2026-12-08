# Playbook: Feature Implementation

Use when adding new behavior, endpoints, modules, or domain logic with well-defined contracts.

---

## Goal
Guarantee that new functionality satisfies explicit invariants and boundary conditions before handing implementation to a `Low-Tier` worker.

## Steps

### 1. Define Contracts & Laws (`High-Tier` / `lawgiver`)
1. Identify the exact public signatures, data shapes, error types, and non-goals.
2. Author immutable `lawFiles` **before** implementation:
   - Contract/type definitions (where the language separates interface/types or test files).
   - Executable acceptance & boundary tests covering happy paths, invalid inputs, empty/zero cases, and error paths.
   - Where supported (`L2`), add property-based tests encoding domain invariants (idempotence, round-trip, conservation, monotonicity).
3. Verify `lawFiles` compile/parse up to the missing implementation (or fail strictly on unimplemented behavior, never on syntax/import bugs in the law itself).
4. Run `gate.mjs init-laws --from-spec <spec.json>` to freeze `lawFiles` and declare disjoint `ownedFiles`.
5. Write a **Low-Inference Work Packet** specifying exact inputs, outputs, invariants, and allowed imports.

### 2. Bounded Implementation (`Low-Tier` / `worker-lite`)
1. Implement the feature strictly inside `ownedFiles`.
2. Run `gate.mjs verify --laws .proofstack/<taskId>.laws.json` after each edit (max 3 cycles).
3. Fix any `ownership`, `antiCheat`, or `commands` failures using exact gate diagnostics.
4. Escalate immediately as `BLOCKED` if a frozen contract is impossible to satisfy without changing an unowned file or a `lawFile`.

### 3. Formal Audit (`High-Tier` / `formal-auditor`)
1. Run `gate.mjs check-receipt` to confirm `VALID` and zero post-verify edits.
2. Inspect the diff for:
   - Over-engineering, dead helpers, or speculative abstractions (*slop*).
   - Vacuous compliance (hardcoding test inputs instead of implementing the general rule).
   - Missing error propagation or unsafe assumptions at module boundaries.
3. Emit `SEALED` or `REJECTED`.
