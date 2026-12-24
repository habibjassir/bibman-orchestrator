# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed
- **`build.mjs` refuses `--engine rust` for bundles.** It built a bundle that called `proofstack-gate` without including it, and the doctor reported `OK`. Project installs still accept it, and say that the binary must be on the PATH.
- **`build.mjs` checks script paths before writing.** `bundle` and `install` stop with the list of paths when a skill or agent points to a script that the layout does not have.

### Removed
- **Two unused exports of `build.mjs`:** `rewriteAgentFrontmatterModel` and `rewriteAgentFrontmatterForAntigravity`.

### Fixed
- **A `bundle` with invalid options keeps the previous output.** It deleted the folder before checking them.
- **The Homebrew formula can be installed.** It pointed to v0.1.0 with a placeholder checksum. It now builds v0.3.1, and the [install steps](docs/signing-and-verification.md) use a local tap.

## [0.3.1] - 2026-12-23

A maintenance release. Update if you use Claude Code on Windows, where the run guard did not cover PowerShell, or if `/orchestrator` merges worktrees, where a local `develop` or `main` could be deleted.

### Changed
- **A failed `gate.mjs verify` says what failed.** Under each failed command it prints up to 12 lines with the failing checks, taken from the whole output, and adds them to the receipt as `failureLines`. Before, it gave only the exit code. The Node, TypeScript and Rust engines do the same.
- **Role settings follow 39 measured runs in Claude Code ([budgets](docs/budgets.md)).**
  - `verifier` runs at the session's effort again: at `low` it sometimes gave the wrong cause for a failure.
  - `security-scout` runs at `high` effort: lower effort missed a real bug.
  - `explorer` stays at `low`.
- **The repo map is written only when it helps.** `/orchestrator` generates it when it cannot name where the code lives. When the brief already says where to look, the map only added tokens.

### Fixed
- **`/telemetry` on Antigravity sees verdicts and refused steps.** It reads the report a subagent sends before its closing sentence, and the result that `ship.mjs`, `gate.mjs` and `doctor.mjs` print when a longer command hides their exit status.
- **`/telemetry` reads the gate's own verdict.** A `gate.mjs verify` that failed was counted as passed when the command hid its exit status, so the first-attempt signal could be wrong.
- **Costs for Opus 5.6, Sonnet 5.6 and Haiku 5.5.** They were reported as `UNPRICED`. Haiku costs more above 100,000 prompt tokens, so a run with a larger prompt stays `UNPRICED`.
- **Text in a heredoc no longer starts the run guard.** Writing a file that contained a doctor preflight command turned the guard on by mistake.
- **The run guard also covers Claude Code's PowerShell tool.** On Windows, a run started with a PowerShell command did not start the guard, and `git` or `gh` typed there was not blocked. The guard also recognizes `git` by its full path.
- **`ship.mjs merge-worktree` no longer deletes long-lived branches.** With `removeWorktree`, a spec that merged `develop` or `main` into a feature branch also deleted that local branch. Those branches, the spec's protected and base branches, and any branch no worktree holds are now kept, with the reason in the result.
- **The repo map no longer stalls on files full of blank lines.** Rust, Java, Kotlin, C#, Swift, Scala, Ruby and PHP files took time that grew with the square of the number of blank lines.

## [0.3.0] - 2026-12-14

Promotes the `v0.3.0-rc.1`–`v0.3.0-rc.3` release candidates to the stable `v0.3.0` release: neutral `src/` layout with per-harness bundles (`claude`, `antigravity`, `agents`) and `scripts/doctor.mjs`, `/security-audit`, `/telemetry` with cost-weighted budgets and workflow signals, zero-token `ship.mjs` and `repo-map.mjs`, layered per-role model resolution, portable PreToolUse run guards for both Claude Code and Antigravity, code-aware anti-cheat parity across Node.js/TypeScript/Rust engines, and starter prompts.

## [0.3.0-rc.3] - 2026-12-14

### Added
- **Run guard in the Antigravity plugin ([ADR 005](docs/decisiones/005-portable-guard-role-models-and-token-controls.md), increment 3).** After live probe H1 confirmed plugin hooks on Antigravity, the Antigravity bundle now ships a root `hooks.json` running `scripts/bibman-hook.mjs` (`src/hooks/antigravity-hook.mjs` with the shared guard core). During an orchestration run (from `doctor.mjs --roles` to `--end-run`), it launches only declared roles, sets each launch's `Model` from the run's table via `overwrite` (keeping single escalations), and blocks coordinator edits outside `.bibman/` and coordinator `git` or `gh` (using `rootConversationId` to leave subagents unblocked). The doctor reports an Antigravity bundle without its hook files as `INVALID_BUNDLE`.
- **Starter prompts:** [docs/starter-prompts.md](docs/starter-prompts.md) has ready-to-adapt requests by project type: a website design in two steps (decide the design, then build it in waves), a feature across modules, a bug fix, a refactor, a security review and a telemetry report. It also covers what a good request carries, which skill to use, and how to choose models for one run.
- **A repo map before exploring ([ADR 005](docs/decisiones/005-portable-guard-role-models-and-token-controls.md), increment 4).** `/orchestrator` writes `.bibman/repo-map.md` with `repo-map.mjs`, a zero-token script. The map lists the repository's files with their exported symbols, within a size budget. Explorers start from it instead of spending steps listing folders and searching for symbols.
- **The run guard enforces more of the workflow in Claude Code ([ADR 005](docs/decisiones/005-portable-guard-role-models-and-token-controls.md), increment 3).** During an orchestration run, the guard:
  - launches only the roles the doctor preflight declared;
  - sets each launch to the model the run's table gives its role, keeping a single escalation above it;
  - rejects an implementer brief without its Owned Files list;
  - stops an implementer from editing outside those files, and `worker-lite` from editing outside its manifest's `ownedFiles` or a frozen law file.

  A second preflight in the same run adds its roles instead of starting over.
- **Choose each role's model for a run, and see it before the run starts ([ADR 005](docs/decisiones/005-portable-guard-role-models-and-token-controls.md), increment 2).** The doctor preflight prints a table with each role's model, effort, and where that choice came from. The first layer that names a model wins:
  1. `--models role=model` in the request;
  2. the project's `.bibman/models.json`, by role or by tier;
  3. the installed bundle.

  The coordinator copies the table into the approval plan, and you can change a model in your answer (`implementer=opus`). When a run changes a role's model, the table tells the coordinator which model to pass on that role's launches. In Claude Code that is `sonnet`, `opus`, `haiku` or `fable`; a full model id is still set when the bundle is built.
  - An invalid `.bibman/models.json` or `--models` stops the run with `CONFIG_ERROR`, instead of running on the wrong models.
  - In Claude Code, the doctor warns when `CLAUDE_CODE_SUBAGENT_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` or `CLAUDE_CODE_SUBAGENT_EFFORT` can override the table.
  - `/telemetry` takes the table of the run (`.bibman/models.resolved.json`) as the declared models, so a model you chose is no longer reported as drift.
- **Reasoning effort per role.** `explorer`, `verifier` and `security-scout` now run at `low` effort in Claude Code, instead of the session's effort. `bibman.config.json` can set `effort` per role when the bundle is built. Antigravity has no such setting, and the doctor says so.
- **Harness notes per bundle.** The workflow skills (`/orchestrator`, `/proofstack`, `/security-audit`) no longer describe Claude Code mechanics in their shared text. Each bundle carries `references/harness-notes.md` for its own harness:
  - how to launch a role and escalate its model;
  - whether isolated worktrees and a guard hook exist;
  - where the doctor lives.

  The Antigravity bundle tells the coordinator to use `invoke_subagent`, to work in the shared tree without worktrees, how the run guard behaves, and that the preset has no mid tier.
- **A run guard in the Claude Code plugin ([ADR 003](docs/decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md), increment 4).** The plugin installs a `PreToolUse` hook that acts only while an orchestration runs, from the doctor preflight until `doctor.mjs --end-run`, for at most 12 hours. During that time it blocks:
  - launching an agent type that is not one of the plugin's roles, so a run can no longer fall back to `general-purpose` agents on the coordinator's model;
  - edits by the coordinator outside `.bibman/`;
  - `git` or `gh` typed by the coordinator.

  Each block tells the coordinator what to do instead. Subagents are never blocked. The doctor now reports a Claude bundle without its hook.
- **Commits, pushes, pull requests and worktree merges through a zero-token script ([ADR 003](docs/decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md), increment 3).** `/orchestrator` ships with `skills/orchestrator/scripts/ship.mjs`. It takes a short JSON spec and runs fixed git and `gh` commands, so no model types git commands. It refuses:
  - force pushes;
  - protected branches (`main`, `master`, plus any listed);
  - files outside the spec, and the `.bibman/` scratch folder;
  - a missing git identity;
  - empty commits.

  It merges worktree branches with a merge commit and aborts cleanly on a conflict. `--dry-run` shows the commands without running them. The coordinator ships only when the plan or the user asks for it.
- **The workflow skills check the install before planning and never fall back silently ([ADR 003](docs/decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md), increment 2):**
  - `/orchestrator`, `/proofstack` and `/security-audit` run the bundle doctor with the roles they will use (`doctor.mjs --roles …`) before planning, and stop with the doctor's errors and the fix when a role is missing, has no model, or uses another harness's tool names.
  - If a role fails to launch later, the run stops and says which role, the exact error, the likely cause and the fix. It no longer reruns the work on `general-purpose` agents, which ran everything on the coordinator's model.
- **`/telemetry` shows where each run spent its steps ([ADR 003](docs/decisiones/003-coordinator-scope-no-silent-fallback-and-attribution.md), increment 1).** A new "Workflow Signals" section reports:
  - steps and new tokens per activity (delegating, editing, git and PRs, commands, zero-token scripts, reading, bookkeeping, answering) for the coordinator and every subagent;
  - warnings when the coordinator of `/orchestrator`, `/proofstack` or `/security-audit` edits files, runs git or runs commands itself, and when subagents run as `general-purpose` instead of a declared role;
  - every zero-token script call (`doctor`, `gate`, `audit-scan`, `facts`, `telemetry`) with its exit status, and the calls a skill was expected to make but did not;
  - review verdicts, findings by severity, a launch timeline and fix rounds. These are signals, not a quality score.

### Changed
- **Turn limits follow the budgets in Claude Code.** Each role's `maxTurns` is now twice its step budget, never under 20. Implementer, reviewer and verifier get more room than before, so a long but legitimate unit is no longer cut off without its report. `explorer`, `verifier` and `security-scout` skip the project's `CLAUDE.md`, since their brief carries what they need.
- **The coordinator plans and decides; subagents do the work (ADR 003, increment 2):**
  - The coordinator of `/orchestrator` runs only the zero-token scripts and one filtered check per wave. Exploring, integration, shared-file wiring, fixes, docs, and git or PR work go to subagents.
  - Plans write each acceptance criterion as a command with its expected result. The coordinator decides from those results, the reviewer's verdict and the reports, without opening diffs.
  - Subagent reports are capped at about 40 lines, with details in `.bibman/reports/`. Every fix goes through a fix brief to a subagent.
  - `/security-audit`'s coordinator writes only the JSON inputs of its scripts, under `.bibman/`, and `/proofstack`'s writes no laws or owned files itself.
  - `/telemetry` now expects the doctor preflight in the three skills, and counts files written under `.bibman/` as script work rather than coordinator edits. Its scope warnings count every tool call, so a command run in the same step as a subagent launch is no longer hidden.
- **Default run budgets from measured runs ([ADR 002](docs/decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md), increment 3):**
  - `/telemetry` now judges the coordinator and the explorer, implementer, reviewer, verifier, security-scout and security-auditor roles against step and new-token limits measured on real runs. A breach is reported, never enforced.
  - The coordinator limits flag sessions that run several increments in one go, the main source of cost.
  - The scout and auditor budgets no longer use the deprecated `maxTotalTokens`.
  - The runs behind each limit are listed in [docs/budgets.md](docs/budgets.md). Most limits are preliminary until more runs exist.
- **`/orchestrator` no longer starts implementing without approval ([ADR 002](docs/decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md), increment 2):**
  - It presents the plan and stops. Only an invocation with `--approved` or a line starting with `Approved plan:` proceeds without waiting, and the plan then says so. An imperative request or an unattended session is not approval.
  - Coordinators save steps (batched tool calls, one message per wave, no polling), since each step re-reads the whole session context.
  - Reports quote token figures from `/telemetry`, or label them as partial when they come from the harness.
- **`/telemetry` reports cost, not just token counts ([ADR 002](docs/decisiones/002-cost-weighted-budgets-and-explicit-plan-approval.md), increment 1):**
  - Each run (coordinator and every subagent) shows its new tokens and an estimated cost from API list prices, and the report shows a session total. Prices live in `src/skills/telemetry/pricing.json`, dated, and a model without a price is reported as `UNPRICED` instead of guessed.
  - The coordinator line adds `baseline_context` (the first step's context, mostly the harness itself) and `overhead` (how much the context grew above it).
  - Budgets accept `maxNewTokens`, `maxEstimatedCostUsd` and, for the coordinator, `maxOverheadAboveBaselineTokens`. `maxTotalTokens` and `maxAvgContextTokens` are deprecated: they still load, but only print warnings.
  - The hand-set 60k coordinator context budget is removed: a Claude Code session already starts above it, so every run reported `OVER_BUDGET`. Calibrated budgets come in a later increment.
- **`bundle --dry-run` validation:** a dry run now reports the same validation errors as a real build, still without writing anything. Build logs use the `[bibman-build]` prefix.
- **Doctor and empty folders:** an empty folder in a bundle (for example an empty `.claude-plugin/` in an Antigravity bundle) no longer counts as a foreign manifest. Only folders that hold files are checked, the same rule the dry run uses.

### Fixed
- **`/telemetry` on Antigravity transcripts (from the Antigravity live release-testing pass):**
  - hook-denied `invoke_subagent` calls are reported under `Failed Subagent Launches` (`blocked-by-hook`) instead of shifting later subagents' transcripts onto the blocked launch;
  - invoked skills are detected from `USER_INPUT` slash commands and `SKILL.md` reads so scope checks run on Antigravity;
  - `args.Path` is read for `edit_file` and `write_file` (so `.bibman/` writes count as `engine`), `Command exited with code N.` sets engine call exit statuses (including PowerShell `Set-Location` prefixes and `ship.mjs branch`), and subagent `send_message` verdicts are captured.
- **UTF-8 BOM in `.bibman/models.json`:** `doctor.mjs` and `guard-state.mjs` now strip an optional leading UTF-8 BOM (`\uFEFF`) before parsing JSON, so files written by Windows PowerShell 5.1 load without `CONFIG_ERROR`.
- **Role models when the doctor runs from the plugin folder:** the doctor reads `.bibman/models.json` from the folder it runs in, so a run started inside the plugin folder ignored the project's models. It now stops with `CONFIG_ERROR` and asks to run it from the project root. A run that stops on `CONFIG_ERROR` no longer shows a launch model, and `/telemetry --plugin-dir` takes the declared models from the installed plugin.
- **Shipping work merged from worktrees:** `ship.mjs` gains a `branch` step that creates the run's feature branch before worktrees are merged into it, and `/orchestrator` ships that work with `push` and `pr`, since the merges already committed it. A `commit` with nothing to commit is now refused before it creates or switches any branch.
- **`/telemetry` findings by severity:** findings written as bullets that open with the severity (`- **Medium:** …`, `- Bajo: …`) are counted, besides the `[High]` tags of the reviewer template.
- **The run guard also blocks git chained to the preflight:** a command that starts an orchestration run and also runs `git` or `gh` is denied, so the preflight cannot carry git past the guard. Git chained to the end of a run is still allowed.
- **`ship.mjs` hardening (from a `/security-audit` run on it, verdict CLEAN):** a remote name can no longer start with `-`, and credentials that `git` or `gh` echo in errors (`user:token@` in URLs, GitHub tokens) are hidden.
- **`/telemetry` quality signal:** the first `gate.mjs verify` attempt counts only workers (`worker-lite`, `implementer`). A lawgiver's verify before the code exists is expected to fail and is no longer counted.
- **Budgets:** the security-auditor limit is recalibrated with a third run (65k new tokens), and `lawgiver`, `worker-lite` and `formal-auditor` get preliminary budgets from the first `/proofstack` run. An unpriced total now says why (Haiku is left out of `pricing.json` on purpose).
- **Worktrees of subagents start from the default branch:** Claude Code creates them from `main` (or the repository's default branch), not from the branch the run works on. `/orchestrator` now asks every worktree brief to merge the run's branch first, which in a measured run would have saved a whole wave.
- **Worktree cleanup:** `ship.mjs merge-worktree` accepts `"removeWorktree": true`. After a successful merge it removes that worktree and deletes its branch, never forced. A worktree with uncommitted changes is kept and reported.
- **`/telemetry` engine calls:**
  - only real runs of the scripts count, including paths held in shell variables, and not paths mentioned in other commands;
  - subcommands are shown only when the script accepts them, so no more `ship.mjs printf`;
  - an exit status is shown only when the command ran that one script.
- **The run guard starts only on a real doctor preflight:** the hook opened a run whenever a shell command merely mentioned the doctor with its roles flag, for example inside a heredoc or a test pattern, and then blocked that session's git commands. It now reacts only to a command segment that runs `node … doctor.mjs`.
- **`/telemetry` no longer counts blocked calls as done:** calls denied by a hook (such as the run guard) are reported as `BLOCKED_BY_HOOK`, not as coordinator edits or commands, and a denied launch is listed as `blocked-by-hook`. A new `COORDINATOR_READS` warning flags coordinator reads of project files.
- **`/orchestrator` preflight checks every role of the plan:** the doctor example listed three roles and could be copied as is. The skill now asks for every role the run uses, and for a second check when the plan adds a role.
- **`/telemetry` report labels:** text from transcripts (subagent descriptions, model names) is printed without control characters, so a transcript cannot add fake lines to the readable report or send terminal escape sequences.
- **`/telemetry` baseline after a compaction or a resumed session:** the coordinator's `baseline_context` was 0 when the first record had no context, so `overhead` equaled the whole peak. The baseline is now the first step with context.
- **`/telemetry` Layer A counted the plugin twice** when run from the plugin's source checkout with `--plugin-dir`: the same skills and agents were measured in `src/` and in the installed folder. Each skill file and agent is now counted once, preferring the installed copy.
- **Doctor on a bundle installed from the Claude desktop app:** the app rewrites agent frontmatter lists without indentation (`- Read` instead of `  - Read`). `scripts/doctor.mjs` read those lists as empty and reported `INVALID_BUNDLE` ("declares no tools") for every agent. It now accepts both forms.

## [0.3.0-rc.2] - 2026-12-11

### Changed
- **One release zip per harness ([ADR 001](docs/decisiones/001-harness-specific-bundles.md), increment 4):**
  - The release workflow publishes `bibman-orchestrator-claude-<version>.zip`, `bibman-orchestrator-antigravity-<version>.zip`, and `bibman-orchestrator-agents-<version>.zip`, each with checksums and attestations. They replace the single `bibman-orchestrator-antigravity-plugin.zip`.
  - The job fails when the tag does not match the manifest version.
  - The agents zip extracts to `.agents/` only, with its README and LICENSE under `.agents/bibman-orchestrator/`, so the project's own files are never overwritten.
- **`npx skills add` keeps finding the skills:** a new `skills.sh.json` declares `./src/skills` as a custom path for the `skills` CLI, since skills no longer live in a standard `skills/` folder.
- **Neutral source and one bundle per harness ([ADR 001](docs/decisiones/001-harness-specific-bundles.md), increment 1):**
  - `skills/` moved to `src/skills/`, and `agents/` to `src/roles/` with neutral frontmatter (`access`, `tier`, `maxTurns`; no `tools` or `model`).
  - The role catalog and the presets are split into `src/roles.json` and `src/presets.json`, and the manifests moved to `src/manifests/`.
  - `adapters/install.mjs` became `build/build.mjs`, with a new `bundle --target claude|antigravity|agents` command that writes `dist/<target>/` (git-ignored). Each bundle carries only its own manifest and tool names.
  - The repository root is no longer an installable plugin: build the bundle for your harness.
  - `reviewer`, `formal-auditor`, and `security-auditor` now declare `read-only-exec`, the access they already used. In Antigravity, `explorer` and `security-scout` (`read-only`) no longer receive `run_command`. The Claude Code agents are unchanged.
  - The release workflow builds the Antigravity zip with `build.mjs bundle`.
- **Lower token use in `/orchestrator` without relaxing its gates:** `implementer` and `reviewer` now run on a new `midTier` (`sonnet` in the `default` and `tiered-strict` presets), with per-launch escalation to the high tier for security-sensitive or design-heavy units. The coordinator runs build, typecheck, lint, and tests directly with filtered output (the `verifier` agent becomes optional), remediation is followed by a delta review of the fix plus the prior findings, and remediation is capped at one cycle before asking. Plans size Work Units for cost (at most 3 implementers per wave, small units merged), briefs carry exact line ranges, and subagent reports are capped at about 20 lines. Lower `maxTurns` for `implementer` (25), `reviewer` (15), `explorer` (15), and `verifier` (10).
- **`midTier` in presets and the installer:** `adapters/presets.json`, `adapters/install.mjs` (`--mid-model`), and `skills/telemetry/scripts/telemetry.mjs` accept an optional `midTier` that falls back to `highTier`, so presets that do not declare it (including `antigravity`) keep their previous models.

### Fixed
- **Claude Code subagent attribution in `/telemetry`:** `skills/telemetry/scripts/telemetry.mjs` pairs each `Agent`/`Task` launch with its transcript by identity (`agent-<agentId>.meta.json` `toolUseId`, or the launch result's `agentId`) instead of by order. Launches that errored or left no transcript are reported under `failedLaunches` rather than shifting every later label. Plugin-namespaced agent types (`<plugin>:<role>`) resolve to their declared role, and `<synthetic>` harness messages are no longer reported as a model or counted as steps.
- **Offline overhead no longer reads as zero when unmeasured:** `analyzeOfflineOverhead` reports `measured: false` and the report prints `NOT_MEASURED` when no skills or agents were found. The new repeatable `--plugin-dir <path>` measures a plugin installed outside the workspace.

### Added
- **Issue forms:** GitHub Issues now offers a **Bug report** form (component, harness, version and zip, doctor output, reproduction) and a **Feature or requirement** form. Blank issues are disabled, and `CONTRIBUTING.md` describes both forms.
- **Per-role models with `bibman.config.json` ([ADR 001](docs/decisiones/001-harness-specific-bundles.md), increment 3):**
  - `build.mjs bundle` and `install` accept `--config <path>` to set models per tier or per role on any target.
  - Precedence, highest first: role, then CLI tier flag, then config tier, then preset.
  - Each resolved role carries a `modelSource` (`role`, `tier`, or `preset`), written to `.agents/roles.json` and shown by `/telemetry models`.
  - Invalid configs fail with exit 2.
- **Bundle guards ([ADR 001](docs/decisiones/001-harness-specific-bundles.md), increment 2):**
  - Every bundle from `build.mjs bundle` carries a `bibman-bundle.json` harness marker and a zero-token `scripts/doctor.mjs`.
  - The doctor reports `HARNESS_MISMATCH` when a bundle runs under another harness (for example, the Antigravity bundle in Claude Code), and `INVALID_BUNDLE` when its manifest or agent tool names belong to another harness.
  - The build runs the same validation and fails instead of writing a mixed bundle.
  - The Claude bundle is its own marketplace (`.claude-plugin/marketplace.json`), so `/plugin marketplace add <folder>` installs it persistently.
  - The Antigravity marker notes that `maxTurns` is not enforced there.
- **New-token totals in `/telemetry`:** the report adds `newTokens` (input + cache write + output + thinking) and `cacheReadTokens` next to the raw grand total.
- **Default `--mode facts` closed-bundle pipeline for `/security-audit` (`preflight`, `commandExecs`, `inputEntries`, verdict cache):** Added single-step `audit-scan.mjs preflight` (combining `facts` + `scanSummary` + capped compact non-fixture pointers), zero-token `extractCommandExecs` and `extractInputEntries` extractors in `skills/security-audit/scripts/facts.mjs`, opt-in `--cache-dir` verdict caching by `bundleSha256` across `bundle` and `validate-verdicts`, and closed-bundle adjudication (`<= 2` rounds without search loops) as the default workflow in `skills/security-audit/SKILL.md`, `agents/security-auditor.md`, and `skills/security-audit/references/report-and-proofstack-bridge.md` (with `--mode deep` opt-in for open exploration).

## [0.3.0-rc.1] - 2026-12-10

### Added
- **Release channels & automatic `--prerelease` publishing:** Added Stable (`v0.2.0`) and Preview / Pre-release (`v0.3.0-rc.1`) download tables in `README.md`, `README.es.md`, and `docs/installation.md`, and updated `.github/workflows/rust-release.yml` to mark hyphenated tags (`vX.Y.Z-rc.N`) as GitHub Pre-releases automatically so `releases/latest` remains on the verified Stable release.
- **Deterministic LF `.gitattributes` & dangling-symlink conformance coverage:** Added root `.gitattributes` (`* text=auto eol=lf` + binary asset rules) and black-box `check-receipt` coverage for dangling symlink retargeting/removal in `engines/conformance/run-conformance.mjs`.
- **Code-aware lexical parity in TypeScript gate engine (`engines/ts/gate.ts`, `SEC-02`):** Ported `--scan-mode code-aware` multi-language lexical projection (TypeScript/JS/Java, Rust, Go, and Python) and eager `scanMode` / `extraAntiCheatRules[].target` validation to `engines/ts/gate.ts`, promoting `LAW-07` and `LAW-08` to the shared cross-engine conformance suite (`engines/conformance/run-conformance.mjs`) and adding parity unit tests in `engines/ts/gate.test.ts`.
- **Facts extraction pipeline for `/security-audit` (`skills/security-audit/scripts/facts.mjs`, `audit-scan.mjs`):** Added zero-token static extractors for filesystem symlink-awareness (`extractFsOps`), cross-module field/flag parity divergence (`extractValidatedFields`, `buildParityMatrix`), and unguarded dictionary lookups (`extractDictLookups`), alongside deterministic evidence range bundling (`bundle`), mechanical citation verification (`validate-verdicts`), optional file-hash caching (`--cache-dir`), and `--mode facts` vs `--mode deep` documentation in `skills/security-audit/SKILL.md` (`tests/security-audit.test.mjs`).
- **Quota-saving preset (`antigravity-eco`) & role/coordinator budget tracking:** Added the `antigravity-eco` preset (`pro` / `flash` / `flash_lite`) and explicit `coordinatorBudget` (`maxAvgContextTokens: 60000`) plus per-role `budget` limits in `adapters/presets.json` (propagated to `.agents/roles.json` via `adapters/install.mjs`), alongside fail-closed `normalizeBudget`, `evaluateBudget`, and `OVER_BUDGET` reporting in `skills/telemetry/scripts/telemetry.mjs` (`tests/telemetry.test.mjs`, `adapters/install.test.mjs`).
- **Bounded `/security-audit` pre-scan CLI options:** Added `likelyFixture` tagging, `--summary` (`--summary-depth`), `--path` (including `--path .` for root-level files), `--exclude-fixtures`, `--compact`, and `--max-pointers` to `skills/security-audit/scripts/audit-scan.mjs` (`tests/security-audit.test.mjs`).
- **Adversarial security audit skill & 0-token pre-scanner (`/security-audit`, `skills/security-audit/scripts/audit-scan.mjs`):** Added read-only `/security-audit` workflow, zero-dependency Node.js 18+ `audit-scan.mjs` CLI (`scan` for full workspace or `--diff <ref>` across secrets/privacy with masked excerpts, GitHub Actions workflow hazards, and code sinks, plus stdout-only `blueprint` generating Proofstack `bugfix` specs), asymmetric read-only subagent definitions `agents/security-scout.md` (`readOnly`) and `agents/security-auditor.md` (`highTier` 4-proof adversarial disproof gate), optional approval-gated bridge to `/proofstack` `bugfix` and `/orchestrator` Law-Guided Waves, preset/installer integration in `adapters/presets.json` and `adapters/install.mjs`, and unit/CLI tests in `tests/security-audit.test.mjs`.
- **Multi-harness model visibility & token telemetry (`/telemetry`, `skills/telemetry/scripts/telemetry.mjs`):** Added zero-dependency Node.js 18+ CLI (`models`, `tokens`, `report`) and `/telemetry` skill separating declared preset/role configuration (`.agents/roles.json`, `agents/*.md`, `adapters/presets.json`) from observed transcript execution (`Antigravity` parent + subagents, `Claude Code` session + `subagents/*.jsonl`, `Codex CLI`, and `Gemini CLI`) and separating progressive-disclosure offline prompt overhead (`L0`–`L4` + excluded zero-token scripts) from real session token counters, with workspace-only reads by default, opt-in `--discover-local`, automatic `<HOME>/...` path redaction, target path rewriting and comma-separated `--skills` in `adapters/install.mjs`, report integration in `/orchestrator` and `/proofstack`, and unit/CLI coverage in `tests/telemetry.test.mjs`.
- **Code-aware anti-cheat scanning in Node.js engine (`skills/proofstack/scripts/gate.mjs`):** Ported `--scan-mode code-aware` multi-language lexical projection (TypeScript/JS/Java, Rust, Go, and Python) plus custom rule `target` filtering (`code`, `comment`, `any`) and early manifest validation, backed by conformance tests (`LAW-01`–`LAW-08`) in `engines/conformance/run-conformance.mjs`.
- **Gemini CLI preset & manifest validator:** Added the `gemini-cli` model preset (`gemini-2.5-pro` / `gemini-2.5-flash` / `gemini-2.5-flash-lite`) in `adapters/presets.json` and exported pure `validatePluginManifest(manifest)` in `adapters/install.mjs` (enforced during `--target antigravity` packaging).

### Fixed
- **Antigravity subagent tool frontmatter:** Translated `agents/*.md` YAML `tools:` from Claude Code names (`Read`, `Write`, `Edit`, `Glob`, `Grep`, `Bash`) and removed `disallowedTools`/`maxTurns` when packaging `--target antigravity` in `adapters/install.mjs`, emitting native `read_file`/`write_file`/`edit_file`/`run_command` tools plus `mainAgent: false` and `subagent: true`.
- **Flat Antigravity plugin `.zip` root:** Packaged `bibman-orchestrator-antigravity-plugin.zip` in `.github/workflows/rust-release.yml` with `plugin.json` at the archive root so Windows/macOS archive extractors create a single-level plugin folder under `~/.gemini/config/plugins/`.

### Security
- **Reject symlinks across all three gate engines (`SEC-01`):** Added non-following path-segment inspection (`lstatSync`/`readlinkSync` and `fs::symlink_metadata`/`fs::read_link`), git index mode `120000` detection (`git ls-files --stage`), symlink guards in `readJsonFile`/`init-laws`, Shield 1 (`symlink_violation`), Shield 2 (`symlinkViolations`), Shield 3 (`gate-symlink` without reading external files), and distinct `SYMLINK\0<segment>\0<target>` hashing in `workspaceFingerprint` across `skills/proofstack/scripts/gate.mjs`, `engines/ts/gate.ts`, and `engines/rust/src/`, backed by cross-engine conformance and Rust unit/CLI tests.
- **Guard dynamic dictionary lookups against `Object.prototype` keys (`SEC-03`):** Protected dynamic preset, profile, role, tier, and CLI flag lookups with `Object.hasOwn` and `Object.create(null)` maps across `adapters/install.mjs`, `skills/telemetry/scripts/telemetry.mjs`, `skills/proofstack/scripts/gate.mjs`, `engines/ts/gate.ts`, `skills/security-audit/scripts/{audit-scan.mjs,facts.mjs}`, and `packaging/homebrew/render-formula.mjs`, returning clean `ConfigError` (exit `2`) for keys such as `toString`, `constructor`, and `__proto__`.
- **Anchor ownership & anti-cheat shields to `baseCommit` across all three engines:** Recorded `baseCommit` (`git rev-parse HEAD`, or `null` on unborn repos) during `init-laws`, evaluated Shield 2 (`ownership`), Shield 3 (`antiCheat`), and `workspaceFingerprint` against `baseCommit` in `skills/proofstack/scripts/gate.mjs`, `engines/ts/gate.ts`, and `engines/rust/` (closing committed, staged, and renamed bypasses plus `reset`/`amend` history rewrites while keeping uncommitted intact `lawFiles` valid), added `baselineMode` (`baseCommit` vs `legacy-HEAD`) and `--expected-laws-sha256` manifest anchoring (`ANCHORED` vs `UNANCHORED`) in `verify` and `check-receipt`, updated auditor instructions (`agents/formal-auditor.md`, `skills/proofstack/SKILL.md`, `skills/proofstack/references/work-packet-templates.md`, `skills/proofstack/references/protocol-v1.md`, `docs/architecture.md`), and covered all behaviors in `engines/conformance/run-conformance.mjs`.

### Changed
- **Lean coordinator discipline for `/security-audit`:** Bound the top-level coordinator to summary/compact metadata without reading source code directly, limited runs to `<= 25` steps and `<= 4` batched auditor groups (`max 3` concurrent, `2` after any `429`), lowered `maxTurns` and enforced range-bounded reads (`±40` lines) with compact returns in `agents/security-scout.md` and `agents/security-auditor.md`, and updated `skills/security-audit/references/report-and-proofstack-bridge.md`.
- **Verification & zip extraction docs:** Simplified [docs/signing-and-verification.md](docs/signing-and-verification.md) for end-release verification (`SHA256SUMS.txt`, `gh attestation verify`, source builds) and updated `bibman-orchestrator-antigravity-plugin.zip` extraction target to `~/.gemini/config/plugins/` across READMEs, `docs/installation.md`, and `.github/workflows/rust-release.yml`.

### Removed
- **Unused code signing policy:** Removed `docs/code-signing-policy.md` and stale links to it.

## [0.2.0] - 2026-12-08

### Added
- **Spanish README (`README.es.md`):** Added [README.es.md](README.es.md) and clickable `style=flat` language-switch badges linking between English and Spanish READMEs.
- **Contributing guide (`CONTRIBUTING.md`) & extracted guides:** Added [CONTRIBUTING.md](CONTRIBUTING.md) covering branching, Conventional Commits, zero-dependency rules, testing checklist, and bug reporting, alongside standalone guides [docs/workflows.md](docs/workflows.md), [docs/installation.md](docs/installation.md), and [docs/engines-and-testing.md](docs/engines-and-testing.md).
- **Universal multi-harness layout & manifests:** Moved canonical `skills/` and `agents/` to repository root for `agentskills.io` / `npx skills add` compatibility and added native `plugin.json` (Antigravity) and `.claude-plugin/plugin.json` (Claude Code) manifests.
- **Antigravity installer target & release zip:** Added preset `antigravity` (`inherit` / `flash` / `flash_lite`) and `--target antigravity` in `adapters/install.mjs` (plus automatic gate command rewriting across targets) and `package-plugin` job in `.github/workflows/rust-release.yml` producing `bibman-orchestrator-antigravity-plugin.zip` with Sigstore attestation.

### Changed
- **Streamlined `README.md`:** Focused the landing page on core purpose, `/orchestrator` vs `/proofstack` comparison, Quick Start, usage examples, and a clean guide index linking to `docs/` and `CONTRIBUTING.md`.
- **Verification & provenance clarity:** Updated `README.md`, `docs/code-signing-policy.md`, `docs/signing-and-verification.md`, `docs/architecture.md`, `docs/roadmap.md`, and `.github/workflows/rust-release.yml` release notes to reflect real SHA-256 checksums and GitHub Artifact Attestations (Sigstore / SLSA).
- **README branding & badges:** Replaced legacy SVG hero banners and badges with trimmed light/dark octopus logo variants (`assets/logo-light.png`, `assets/logo-dark.png`), web-optimized `assets/BibmanOrchestratorBanner.jpg`, and `style=flat` dynamic badges aligned with the banner palette (`#009CFD`, `#4214BD`, `#161616`), removing `assets/banner-*.svg` and `assets/badges/`.

### Fixed
- **Release workflow repository context:** Passed `GH_REPO` (`${{ github.repository }}`) and `--repo "$GH_REPO"` explicitly to `gh release view`, `upload`, and `create` in `.github/workflows/rust-release.yml` so `publish-release` succeeds without a `.git` checkout.

### Removed
- **Unused SignPath CI signing hook:** Removed the unconfigured SignPath signing steps from `.github/workflows/rust-release.yml` and SignPath-specific setup instructions from active documentation (`docs/code-signing-policy.md`, `docs/signing-and-verification.md`, `docs/architecture.md`, `docs/roadmap.md`).

## [0.1.0] - 2026-12-08

### Added
- **GitHub Release SignPath attribution & artifact filter:** Added SignPath Foundation attribution, policy links, and verification summary header to GitHub Release notes, and filtered `actions/download-artifact@v4` with `pattern: proofstack-gate-*` in `.github/workflows/rust-release.yml`.
- **SignPath Foundation policies:** Added `docs/code-signing-policy.md` and [docs/privacy-policy.md](docs/privacy-policy.md), with links and SignPath Foundation attribution in `README.md` and `docs/signing-and-verification.md`.
- **Sigstore build provenance & `SHA256SUMS.txt`:** Added `actions/attest-build-provenance@v2` across Linux, Windows, and macOS release builds plus consolidated `SHA256SUMS.txt` in `.github/workflows/rust-release.yml`.
- **Windows SignPath Foundation signing hook:** Added optional `signpath/github-action-submit-signing-request@v3` integration in `rust-release.yml` gated on repository secrets/variables, running before checksum and attestation generation.
- **Homebrew packaging (`packaging/homebrew/`):** Added source-build formula (`proofstack-gate.rb`), deterministic renderer (`render-formula.mjs`), and tests (`render-formula.test.mjs`) wired into CI.
- **Verification documentation:** Added `docs/signing-and-verification.md` covering `sha256sum`, `gh attestation verify`, Homebrew installation, and SignPath Foundation setup.
- **Code-aware anti-cheat scanning (`engines/rust/src/lexer.rs`):** Added multi-language lexical projection (`--scan-mode code-aware` / `"scanMode": "code-aware"`) in the Rust gate engine covering TypeScript/JS/Java, Rust, Go, and Python so code rules ignore comments/strings and comment-directive rules ignore string literals.
- **Multi-provider presets & portable installer (`adapters/`):** Added `presets.json` (`default`, `tiered-strict`, `openai`, `local-oss`, `open-weights`, `abstract`), zero-dependency `install.mjs` targeting `.claude/`, `.agents/skills/` (with `.agents/roles.json`), or dual layouts with selectable gate engines (`node`, `ts`, `rust`), plus unit and CLI tests (`install.test.mjs`).
- **Zero-dependency Rust CLI gate engine (`engines/rust/`):** Standalone `proofstack-gate` crate using only the Rust standard library (built-in SHA-256, RFC 8259 JSON, regex engine, Protocol v1 shields, and unit + end-to-end CLI tests).
- **GitHub Actions CI & release workflows (`.github/workflows/`):** Added `ci.yml` (conformance checks on PRs and `main` with path-filtered Rust jobs) and `rust-release.yml` (cross-platform binary builds on `v*` tags or manual dispatch), plus `engines/rust/target/` in `.gitignore`.
- **Native TypeScript gate engine (`engines/ts/`):** Zero-dependency Protocol v1 implementation (`gate.ts`) using strictly erasable syntax for Node.js 22.6+, Bun, and Deno, paired with unit and cross-engine parity tests (`gate.test.ts`) and `tsconfig.json`.
- **Self-hosted README badges (`assets/badges/`):** Local SVG badges for skills, subagents, verification, safety, and license.
- **Proofstack skill (`.claude/skills/proofstack/`):** Formal-first delegation workflow separating immutable specifications (`LAWS`) from bounded implementation (`PROOF`) and read-only auditing.
- **Playbooks:** Structured workflows for `feature`, `bugfix`, `refactor`, and `arena` tasks.
- **Protocol v1 specification:** Standardized CLI subcommands (`init-laws`, `verify`, `check-receipt`, `profiles`), `.laws.json` / `.proof.json` schemas, exit codes, and deterministic `workspaceFingerprint` algorithm.
- **Node.js 18+ deterministic gate engine (`gate.mjs`):** Zero-dependency verification script enforcing SHA-256 law immutability, strict `ownedFiles` boundaries via `git status`, anti-cheat scanning across 7 built-in profiles (`generic`, `typescript`, `javascript`, `python`, `rust`, `go`, `java`), diff-line budgets, and command execution receipts.
- **Shared conformance suite (`engines/conformance/`):** Black-box Protocol v1 test suite reusable across alternative gate engine implementations.
- **Subagent adapters (`.claude/agents/`):** Added `lawgiver`, `worker-lite`, and `formal-auditor` definitions.
- **Technical documentation:** Added `docs/architecture.md` and `docs/roadmap.md`, and ignored ephemeral `.proofstack/` artifacts in `.gitignore`.

### Changed
- **README badges & layout:** Replaced external `img.shields.io` badge URLs with self-hosted SVGs in `assets/badges/` and documented `engines/ts/`.
- **Conformance runner:** Resolved relative `PROOFSTACK_ENGINE_CMD` script paths against the repository root before spawning isolated temp-repo checks.
- **Orchestrator composition:** Added an optional Law-Guided Waves integration hook to `.claude/skills/orchestrator/SKILL.md`.
- **README:** Updated installation, layout, gate engine, and documentation sections.
