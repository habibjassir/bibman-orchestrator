# Playbook: Behavior-Preserving Refactor

Use when restructuring internals, simplifying complex logic, or splitting modules without altering external behavior.

---

## Goal
Prove observational equivalence before and after the refactor while preventing scope creep.

## Steps

### 1. Lock Characterization Laws (`High-Tier` / `lawgiver`)
1. Identify every external caller, public signature, and observable side effect of the target module.
2. Write or select **characterization & equivalence tests** in `lawFiles` covering normal outputs, error payloads, ordering, and boundary inputs.
3. **Pre-Freeze Green Check:** Execute `verifyCommands` against the **unmodified** code and confirm all characterization laws currently **PASS**.
4. Freeze `lawFiles` via `gate.mjs init-laws`, enforce strict `ownedFiles`, and set a realistic `maxDiffLines` budget to prevent runaway rewrites.
5. Specify in the **Low-Inference Work Packet** which internal patterns to eliminate and which external contracts must remain byte-for-byte / behaviorally identical.

### 2. Bounded Refactor (`Low-Tier` / `worker-lite`)
1. Refactor strictly inside `ownedFiles` without changing public exports or swallowing errors.
2. Run `gate.mjs verify --laws .proofstack/<taskId>.laws.json` (max 3 cycles).
3. Verify `diffLines <= maxDiffLines` and zero anti-cheat findings.

### 3. Equivalence & Anti-Slop Audit (`High-Tier` / `formal-auditor`)
1. Run `gate.mjs check-receipt` to confirm `VALID`.
2. Audit the diff to verify:
   - Complexity actually decreased (no gratuitous wrapper layers or over-abstraction).
   - No silent behavioral drift in edge cases not yet covered by `lawFiles`.
3. Emit `SEALED` or `REJECTED`.
