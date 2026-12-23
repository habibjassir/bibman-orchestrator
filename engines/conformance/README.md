# Proofstack Engine Conformance Suite

Shared black-box behavioral test suite for every deterministic gate engine implementing **Protocol v1** ([protocol-v1.md](../../src/skills/proofstack/references/protocol-v1.md)).

Any engine implementation — **Node.js 18+** (default), **TypeScript**, or **Rust** — must pass 100% of the CLI conformance tests in `run-conformance.mjs` without skips or relaxed assertions.

## Running Against the Default Node.js 18+ Engine

```bash
node --test engines/conformance/run-conformance.mjs
```

## Running Against an Alternative Engine

Set `PROOFSTACK_ENGINE_CMD` to the command that invokes the target engine binary or script:

```bash
# TypeScript engine example (Node 22.6+ / Bun / Deno)
PROOFSTACK_ENGINE_CMD="node engines/ts/gate.ts" node --test engines/conformance/run-conformance.mjs

# Rust engine example
PROOFSTACK_ENGINE_CMD="./engines/rust/target/release/proofstack-gate" node --test engines/conformance/run-conformance.mjs
```

When `PROOFSTACK_ENGINE_CMD` is set, the Node-specific unit test section is skipped automatically while all Protocol v1 CLI conformance tests execute against the configured engine.
