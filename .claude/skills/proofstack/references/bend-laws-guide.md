# Bend-Inspired `LAWS` Guide (Language-Agnostic)

How to translate the principles of **Bend 2** (`LAWS.bend` / `PROOF.bend`, minimal type inference, resource awareness, and fast deterministic checking) into **any programming language**.

---

## 1. The Four Bend Principles Applied to General Codebases

| Bend 2 Concept | Proofstack Equivalent (Any Stack) | Why It Stops Low-Tier Mistakes |
| :--- | :--- | :--- |
| **`LAWS.bend` vs. `PROOF.bend`** | `lawFiles` (hashed, read-only for workers) vs. `ownedFiles` (mutable implementation) | A Low-Tier worker cannot "fix" a failing check by weakening the test or loosening the contract. |
| **Minimal Type Inference** | **Low-Inference Work Packets**: explicit signatures, return types, error unions, state transitions, and nullability | Removes ambiguity so a smaller model never has to guess what shape a caller expects. |
| **Affine / Resource-Aware Types** | **Strict Disjoint File Ownership** + explicit state-lifecycle laws (open/close, idempotence, single-consume tokens) | Prevents parallel edit collisions and encodes cleanup/ownership rules directly in tests. |
| **Sub-Second Proof Loop** | Targeted `verifyCommands` (fast unit/property tests + strict typecheck first, full suite last) | Gives `worker-lite` tight deterministic feedback in seconds per cycle. |

---

## 2. Writing Non-Vacuous `LAWS` Across Languages

A **vacuous proof** passes checks without guaranteeing real behavior (for example, testing a mock instead of the real function, or only testing one trivial input that can be hardcoded).

Strengthen every `lawFile` with these five patterns:

1. **Universal Properties (`L2` Property-Based Testing):**
   - **TypeScript:** `fast-check` (`fc.assert(fc.property(...))`)
   - **Python:** `hypothesis` (`@given(...)`)
   - **Rust:** `proptest` or `quickcheck`
   - **Go:** `testing/quick` or `rapid`
   - **Java:** `jqwik`
   Test algebraic laws that hold for *all* valid inputs:
   - *Round-trip:* `decode(encode(x)) === x`
   - *Idempotence:* `normalize(normalize(x)) === normalize(x)`
   - *Invariant preservation:* total balance before transfer === total balance after transfer
   - *Oracle equivalence:* fast implementation matches slow reference implementation
2. **Closed Domain Modeling (Make Illegal States Unrepresentable):**
   - Prefer discriminated unions (`type Result<T, E> = ...`), Rust `enum`s, Python `Literal` / `dataclass(frozen=True)`, or sealed interfaces over loose strings/booleans.
   - Freeze the contract file in `lawFiles` so `worker-lite` must satisfy the exact exhaustiveness checks.
3. **Explicit Boundary & Failure Laws:**
   - Every `LAW-XX` statement should pair a happy-path invariant with at least one negative/boundary law (empty input, `0`, `-1`, duplicate keys, expired timestamp, malformed payload).
4. **No Self-Mocking:**
   - Never mock the module listed in `ownedFiles`. Mock only external I/O boundaries (clock, network, filesystem) through explicit injected interfaces frozen in `lawFiles`.
5. **Pre-Freeze Baseline Discipline:**
   - **Feature:** `lawFiles` fail *only* because the target behavior is missing/unimplemented.
   - **Bugfix:** `lawFiles` fail *for the exact bug* before freezing.
   - **Refactor:** `lawFiles` pass *against the original implementation* before freezing.
