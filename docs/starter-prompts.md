# Starter Prompts

Ready-to-adapt requests for common projects. Each one says which skill fits, why, and what to put in the request. The examples are in English, but a request can be written in any language.

---

## What a good request carries

Every skill works best when the request names the same few things. Missing ones turn into questions or into guesses.

| Part | Why it matters | Example |
| :--- | :--- | :--- |
| **Goal** | The one outcome the run is for | "Fix `max(a, b)`: it returns the smaller number." |
| **Scope** | The files or areas involved, and what is out of scope | "Only `src/billing/`. Do not touch the public API." |
| **Acceptance commands** | How the run proves it is done. The coordinator only trusts commands and the reviewer's verdict | "`npm run build`, `npm run lint` and `npm test` pass." |
| **Constraints** | The rules the work must follow | "Keep the existing types. Texts come from the translation files." |
| **Models (optional)** | A role on a different model for this run only | "Use opus for the implementer." |
| **Approval** | Without `--approved`, the run stops after the plan and waits for you | `/orchestrator --approved …` only when the plan is already clear |
| **Shipping** | Whether to commit, push or open a pull request | "Do not commit." or "Open a PR to `develop`." |

---

## Which skill to use

| You want to… | Use | Not worth it when… |
| :--- | :--- | :--- |
| Build or change something across several files or modules, with parts that can run in parallel | `/orchestrator` | It is one component or a one-file change: a normal session is cheaper. |
| Fix a bug or refactor with a proof that it works and that the tests were not bent | `/proofstack` (`bugfix`, `refactor`, `feature`) | There is no way to write a test or check for the behavior. |
| Find security or privacy problems before a release or a merge | `/security-audit` | You want a general code review: use the orchestrator's reviewer. |
| See which models ran and what a run cost | `/telemetry` | — |

---

## Recipes

### 1. A website or web app design

Visual judgment stays with you: the orchestrator's roles cannot open a browser. So the work goes in two steps.

**Step 1 — decide the design first, in a normal session.** Ask for two or three directions with a sketch each, pick or combine one, and save the result in a short file such as `docs/design.md`:

- design tokens: colors (light and dark), type scale, spacing, radius;
- pages and their sections, in order;
- components and their states (hover, focus, disabled, error);
- constraints: stack, minimum width (for example 375 px), accessibility, texts from translation files.

That file is the contract every implementer gets in its brief, so nobody invents the style.

**Step 2 — build it in waves.** Leave out `--approved` so you can check the plan first:

```text
/orchestrator Build the site from docs/design.md (Vite + React + CSS Modules).
Pages: home, pricing and contact, with a shared header and footer.
Wave 1: design tokens and the base layout, in one unit (every page depends on them).
Wave 2: one implementer per page, each owning only its page's files.
Wave 3: integration, dark mode and the 375 px width.
Acceptance: `npm run build` and `npm run lint` with no errors, `npm test` green.
Use opus for the wave 1 implementer. Do not commit.
```

- **Shared files in one unit.** Tokens, the layout and the router are what every page touches. Two implementers editing them in the same wave would collide, and the run guard blocks edits outside a unit's owned files.
- **Acceptance as commands.** If the project has Playwright or an accessibility check (axe), add it (`npx playwright test`) so those are measured too.
- **A stronger model only where the style is decided.** Pages built from the tokens run on the default model.

**Step 3 — review it yourself.** Open the dev server and check interactions, dark mode and narrow widths. Send what you want changed as a new, short run with the exact change.

### 2. A feature across several modules

```text
/orchestrator Add CSV export to the reports page.
Scope: `src/reports/` (UI and API client) and `server/routes/reports.ts`. Do not change the report schema.
Acceptance: `npm test` and `npm run typecheck` pass; a new test covers an export of 0, 1 and 1,000 rows.
Open a PR to `develop` when it passes.
```

Name the boundary between modules (here, the API route) so the plan can freeze it as an interface contract before the implementers start in parallel.

### 3. A bug fix with a regression proof

```text
/proofstack bugfix Token refresh runs twice when two requests expire together.
Expected: one refresh, and both requests retry with the new token.
Do not change the public types in `src/auth/types.ts`.
```

The lawgiver writes a failing regression test and freezes it, a low-tier worker fixes the code without being able to edit that test, and an independent auditor seals the result.

### 4. A refactor that must not change behavior

```text
/proofstack refactor Split `src/billing/invoice.ts` (1,200 lines) into calculation, formatting and persistence modules.
Behavior and exports stay the same. Acceptance: `npm test` passes before and after.
```

### 5. A security review before a release or a merge

The argument is the whole repository, a `--diff <git-ref>`, or one folder or module, plus an optional `--mode`:

```text
/security-audit --diff develop
```

```text
/security-audit --mode deep src/server/
```

`--mode facts` (the default) is a low-cost pass over what the static pre-scan finds. `--mode deep` sends scouts to look for new kinds of problems in one area; use it on the code that handles input, authentication or money.

### 6. See what a run used

```text
/telemetry report
```

It shows the model each role ran on against the one it was declared on, the tokens and the estimated cost of each role, and whether the run stayed within its budget.

---

## Choosing models for one run

The doctor shows each role's model before the run starts, and the first layer that names one wins:

1. the request: "use opus for the implementer" becomes `--models implementer=opus`;
2. the project file `.bibman/models.json`;
3. the installed bundle.

A project that always wants a cheaper reviewer and explorer can keep this in `.bibman/models.json`:

```json
{ "schemaVersion": "1.0", "tiers": { "readOnly": "haiku" }, "roles": { "reviewer": { "model": "haiku" } } }
```

In Claude Code, a per-run model is one of `sonnet`, `opus`, `haiku` or `fable`. Reasoning effort is set when the bundle is built, not per run.
