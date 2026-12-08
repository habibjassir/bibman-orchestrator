# Proofstack TypeScript Gate Engine

Zero-dependency native **TypeScript** implementation of **Protocol v1** ([protocol-v1.md](../../.claude/skills/proofstack/references/protocol-v1.md)).

## Requirements

Uses strictly erasable TypeScript syntax so it executes directly without a build step on:
- **Node.js 22.6+** (tested on Node 22.23)
- **Bun** (`bun engines/ts/gate.ts ...`)
- **Deno** (`deno run --allow-read --allow-write --allow-run engines/ts/gate.ts ...`)

## Direct Usage

```bash
node engines/ts/gate.ts profiles --json
node engines/ts/gate.ts init-laws --from-spec .proofstack/task.spec.json --json
node engines/ts/gate.ts verify --laws .proofstack/task.laws.json
node engines/ts/gate.ts check-receipt --laws .proofstack/task.laws.json --proof .proofstack/task.proof.json
```

## Verification

Run TypeScript unit & cross-engine parity tests:

```bash
node --test engines/ts/gate.test.ts
```

Run the shared Protocol v1 conformance suite against this engine:

```bash
PROOFSTACK_ENGINE_CMD="node engines/ts/gate.ts" node --test engines/conformance/run-conformance.mjs
```
