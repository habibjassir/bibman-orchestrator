import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(__dirname, '..', 'src', 'skills', 'orchestrator');

/** @param {string} rel */
const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

// Contract tests for ADR 002 decisions 4–6: the skill text must keep these rules,
// since the coordinator only follows what the prompt says.
describe('/orchestrator approval gate and reporting rules (ADR 002, increment 2)', () => {
  const skill = read('SKILL.md');
  const templates = read('references/delegation-templates.md');
  const checklist = read('references/verification-checklist.md');
  const patterns = read('references/coordination-patterns.md');

  it('allows skipping the stop only with an explicit marker, and never by inference', () => {
    assert.match(skill, /argument-hint: ".*\[--approved\]"/);
    for (const doc of [skill, templates, checklist]) {
      assert.ok(doc.includes('`--approved`'), 'names --approved');
      assert.ok(doc.includes('Approved plan:'), 'names the Approved plan: line');
    }
    assert.match(skill, /Never infer approval from an imperative brief/);
    assert.match(skill, /absence of a human/);
    assert.match(skill, /If you cannot stop and wait, end with the plan and the approval question; do not proceed\./);
    assert.match(checklist, /An imperative brief or an unattended session is not approval\./);
  });

  it('prints the plan and states the pre-approval when it proceeds without waiting', () => {
    assert.match(skill, /\*\*Pre-approved runs\*\*.*print the plan anyway, state in one line that the run proceeds under explicit pre-approval/);
    assert.match(templates, /Proceeding under explicit pre-approval/);
    // The default ending still asks and still guarantees nothing was modified.
    assert.match(templates, /Reply with approval \(or requested adjustments\) to begin Wave 1\. No files have been modified\./);
  });

  it('asks coordinators to save steps', () => {
    assert.match(skill, /\*\*Coordinator step economy\.\*\*/);
    assert.match(skill, /launch every subagent of a wave in one message/);
    assert.match(skill, /wait for subagent notifications instead of polling/);
    assert.match(patterns, /\*\*Coordinator step count\*\*/);
  });

  it('never presents partial token counts as totals', () => {
    assert.match(skill, /Token figures appear only quoted from a `\/telemetry` run or labeled "harness-reported, partial"/);
    assert.match(templates, /labeled "harness-reported, partial"\. Never present partial counts as totals\./);
  });
});

// Contract tests for ADR 003 increment 2: preflight, no silent fallback, coordinator scope,
// verification from evidence, compact reports and the fix loop, in all three workflow skills.
describe('Coordinator scope, preflight and no silent fallback (ADR 003, increment 2)', () => {
  const skill = read('SKILL.md');
  const templates = read('references/delegation-templates.md');
  const checklist = read('references/verification-checklist.md');
  const patterns = read('references/coordination-patterns.md');
  const readSkill = (/** @type {string} */ name, rel = 'SKILL.md') =>
    fs.readFileSync(path.resolve(SKILL_DIR, '..', name, rel), 'utf8').replace(/\r\n/g, '\n');
  const security = readSkill('security-audit');
  const proofstack = readSkill('proofstack');
  const adapters = readSkill('proofstack', 'references/harness-adapters.md');

  it('runs the doctor with the roles of the run before planning, and stops on a broken install', () => {
    assert.match(skill, /### Phase 0 — Preflight \(Zero Tokens\)/);
    assert.match(skill, /doctor\.mjs --roles explorer,implementer,reviewer --json/);
    assert.match(skill, /\*\*every role this run will use\*\*\. The example below lists the usual three; it is not a fixed list/);
    assert.match(skill, /If the plan you write in Phase 2 adds a role that was not checked, run the doctor again with every role of the run, the new one included, before launching it\./);
    assert.match(checklist, /Every role the plan uses passed the doctor/);
    assert.match(skill, /`INVALID_BUNDLE` or `HARNESS_MISMATCH`.*stop before planning/);
    assert.match(skill, /Doctor preflight: not available/);
    assert.match(checklist, /### Gate 0: Phase 0 → Phase 1/);
    assert.match(security, /doctor\.mjs --roles security-auditor --json/);
    assert.match(proofstack, /doctor\.mjs --roles lawgiver,worker-lite,formal-auditor --json/);
  });

  it('never falls back to general-purpose: a failed launch stops the run with the error, cause and fix', () => {
    for (const doc of [skill, security, proofstack]) {
      assert.match(doc, /Never relaunch the work on `general-purpose`/);
    }
    assert.ok(!/Fallback Built-in Type/.test(skill), 'orchestrator roster has no fallback column');
    assert.ok(!/Fallback Built-in Type/.test(security), 'security-audit roster has no fallback column');
    assert.ok(!/Graceful Fallback/.test(patterns));
    assert.match(patterns, /## 4\. Role Failure Protocol \(No Fallback\)/);
    assert.match(patterns, /\*\*Run stopped: role `<role>` could not launch\.\*\*/);
    assert.match(patterns, /Running again is the user's decision\./);
    assert.match(adapters, /Only for a harness that has no subagents at all/);
  });

  it('limits the coordinator to planning, briefs, zero-token scripts and one check per wave', () => {
    assert.match(skill, /\*\*Coordinator Scope — Plan, Instruct, Decide:\*\*/);
    assert.match(skill, /at most \*\*one\*\* aggregate verification command per wave/);
    assert.match(skill, /Everything else goes to a subagent:.*conflict resolution, fixes, and docs\. Never run `git` or `gh` yourself\./);
    assert.match(skill, /Once Phase 0 starts, Core Principle 1 applies until the final report\./);
    assert.ok(!/do small shared-file wiring yourself/.test(skill), 'no wiring by the coordinator');
    assert.ok(!/a few targeted `Grep`\/ranged `Read` calls answer/.test(skill), 'no exploring by the coordinator');
    assert.match(checklist, /The coordinator made no edits and ran no commands other than zero-token scripts and that check\./);
    assert.match(security, /\*\*Write nothing but script inputs\.\*\*/);
    assert.match(proofstack, /It writes no `lawFiles` and no `ownedFiles` itself/);
  });

  it('decides from acceptance commands, the reviewer verdict and the reports, without opening diffs', () => {
    assert.match(skill, /never open diffs or source files to verify/);
    assert.match(skill, /ask the `reviewer` a precise question instead of reading the code yourself/);
    assert.match(skill, /\*\*Acceptance Commands:\*\* write every acceptance criterion as a command with its expected result/);
    assert.match(templates, /\*\*Acceptance Commands\*\* \(how the coordinator will decide, without reading code\)/);
    assert.match(checklist, /Every acceptance criterion has an Acceptance Command with an expected result\./);
  });

  it('caps reports at about 40 lines with details in .bibman/reports, and sends every fix to a subagent', () => {
    assert.match(skill, /Every subagent report is at most \*\*~40 lines\*\*/);
    assert.match(skill, /`\.bibman\/reports\/<unit-id>\.md`/);
    assert.match(skill, /`\.bibman\/` never goes into a commit/);
    assert.match(templates, /\*\*Details File:\*\* `\.bibman\/reports\/<WU-ID>\.md` or `None`/);
    assert.match(templates, /stop and report `BLOCKED` with the question instead of guessing/);
    assert.match(skill, /run one remediation wave of fix briefs\. Never fix anything yourself\./);
    assert.match(skill, /put "Fix" in each unit's description/);
    assert.match(checklist, /Any fix was made by a subagent from a fix brief, never by the coordinator\./);
  });
});

// Contract tests for ADR 003 increment 3: git and PR work goes through the zero-token ship script.
describe('Shipping through ship.mjs (ADR 003, increment 3)', () => {
  const skill = read('SKILL.md');
  const templates = read('references/delegation-templates.md');
  const patterns = read('references/coordination-patterns.md');
  const checklist = read('references/verification-checklist.md');

  it('ships the script inside the skill and lists it among the allowed scripts', () => {
    assert.ok(fs.existsSync(path.join(SKILL_DIR, 'scripts', 'ship.mjs')));
    assert.match(skill, /the zero-token scripts \(`doctor\.mjs`, `ship\.mjs`,/);
    assert.match(skill, /Commits, pushes, pull requests and worktree merges go through `ship\.mjs`/);
  });

  it('ships only when asked, from a spec, and never works around a refusal', () => {
    assert.match(skill, /### Shipping \(Commits, Pushes, Pull Requests, Worktree Merges\)/);
    assert.match(skill, /Pushing and opening a PR publish work, so neither is ever implied\./);
    assert.match(skill, /node skills\/orchestrator\/scripts\/ship\.mjs <branch\|commit\|push\|pr\|ship\|merge-worktree> --spec \.bibman\/ship\.json --json/);
    assert.match(skill, /\*\*Work that arrived through worktree merges is already committed\*\*/);
    assert.match(skill, /create the run's feature branch with `ship\.mjs branch`/);
    assert.match(skill, /Never work around a refusal with your own git commands\./);
    assert.match(templates, /## 7\. Ship Spec \(`\.bibman\/ship\.json`, for `ship\.mjs`\)/);
    assert.match(checklist, /went through `ship\.mjs` and its result is quoted; no refusal was worked around/);
  });

  it('merges worktrees with the script and sends conflicts to an integration unit', () => {
    assert.match(skill, /`ship\.mjs merge-worktree`/);
    assert.match(patterns, /run `ship\.mjs merge-worktree` with `"removeWorktree": true` once per worktree branch, in Work Unit order/);
    assert.match(patterns, /Brief one `implementer` to resolve them against the frozen Interface Contracts/);
    assert.ok(!/Resolve Conflicts Centrally/.test(patterns), 'the coordinator no longer resolves conflicts');
  });
});

// Contract tests for ADR 003 increment 4: the Claude Code run guard hook.
describe('Run guard hook (ADR 003, increment 4)', () => {
  const skill = read('SKILL.md');
  const checklist = read('references/verification-checklist.md');
  const readSkill = (/** @type {string} */ name) =>
    fs.readFileSync(path.resolve(SKILL_DIR, '..', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');

  it('tells every workflow coordinator that the preflight starts the guard and how to end the run', () => {
    assert.match(skill, /\*\*Run guard \(harnesses with a guard hook, see the harness notes\):\*\* where the bundle installs one, the preflight also starts a guard/);
    assert.match(skill, /On every harness, with or without a guard, end the run with `node <bundle root>\/scripts\/doctor\.mjs --end-run`/);
    assert.match(skill, /A blocked call returns the reason: follow it instead of working around it\./);
    assert.match(skill, /Then end the run: `node <bundle root>\/scripts\/doctor\.mjs --end-run`/);
    assert.match(checklist, /The run ended with `doctor\.mjs --end-run` after the final report\./);
    for (const name of ['security-audit', 'proofstack']) {
      assert.match(readSkill(name), /the preflight also starts the run guard hook/);
      assert.match(readSkill(name), /doctor\.mjs --end-run/);
    }
  });
});

// Contract tests for the multi-wave run findings: worktree base and cleanup.
describe('Worktree base and cleanup (multi-wave run findings)', () => {
  const skill = read('SKILL.md');
  const patterns = read('references/coordination-patterns.md');
  const templates = read('references/delegation-templates.md');

  it('tells the coordinator that subagent worktrees start from the default branch and must sync first', () => {
    assert.match(skill, /\*\*Worktree base:\*\* a subagent's worktree must start from the branch this run works on\. Where the harness creates it from another branch \(Claude Code uses the default branch\)/);
    assert.match(patterns, /\*\*Sync first when the run is not on the default branch\.\*\*/);
    assert.match(patterns, /`\{ "mergeBranch": "<run branch>", "utc": true \}`/);
  });

  it('merges worktrees with removeWorktree and reports the ones it keeps', () => {
    assert.match(skill, /`ship\.mjs merge-worktree` and `"removeWorktree": true`/);
    assert.match(patterns, /`removeWorktree` removes each merged worktree and deletes its branch, never forced/);
    assert.match(templates, /\| `removeWorktree` \| `merge-worktree` \|/);
  });
});

// Harness-neutral skills with per-harness notes (release testing groundwork for Antigravity).
describe('Harness-neutral skills and harness notes', () => {
  const ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
  const skillText = (/** @type {string} */ name) => fs.readFileSync(path.join(ROOT, 'src', 'skills', name, 'SKILL.md'), 'utf8');

  it('keeps Claude Code mechanics out of the shared SKILL.md files', () => {
    for (const name of ['orchestrator', 'security-audit', 'proofstack']) {
      const text = skillText(name);
      assert.ok(!/`Agent` (?:tool|calls)|subagent_type|isolation: "worktree"|PreToolUse/.test(text), `${name}/SKILL.md names a Claude Code mechanism`);
      assert.match(text, /harness-notes\.md/, `${name}/SKILL.md points to its harness notes`);
    }
  });

  it('ships a neutral notes file in the source and a note per harness for every workflow skill', () => {
    for (const name of ['orchestrator', 'security-audit', 'proofstack']) {
      assert.ok(fs.existsSync(path.join(ROOT, 'src', 'skills', name, 'references', 'harness-notes.md')), `${name} neutral notes`);
      for (const harness of ['claude', 'antigravity']) {
        const notes = fs.readFileSync(path.join(ROOT, 'src', 'harness-notes', harness, `${name}.md`), 'utf8');
        assert.match(notes, new RegExp(`^# Harness Notes: ${harness === 'claude' ? 'Claude Code' : 'Antigravity'}`));
      }
    }
    const agy = fs.readFileSync(path.join(ROOT, 'src', 'harness-notes', 'antigravity', 'orchestrator.md'), 'utf8');
    assert.match(agy, /invoke_subagent/);
    assert.match(agy, /## No isolated worktrees/);
    assert.match(agy, /## Run guard/);
    assert.match(agy, /hooks\.json/);
    assert.ok(!/`Agent` tool/.test(agy));
  });
});

describe('Role models from the doctor (ADR 005, increment 2)', () => {
  const ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
  const skillText = (/** @type {string} */ name) =>
    fs.readFileSync(path.join(ROOT, 'src', 'skills', name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');

  it('every workflow skill stops on CONFIG_ERROR and passes the launch model the doctor gives', () => {
    for (const name of ['orchestrator', 'security-audit', 'proofstack']) {
      const text = skillText(name);
      assert.match(text, /CONFIG_ERROR/, `${name} stops on CONFIG_ERROR`);
      assert.match(text, /launch it with model "<m>"/, `${name} passes the launch model`);
      assert.match(text, /\.bibman\/models\.json/, `${name} names the project layer`);
      assert.match(text, /WARNING/, `${name} reports doctor warnings`);
    }
  });

  it('only the person changes a model; the coordinator keeps the single-launch escalation', () => {
    const text = skillText('orchestrator');
    assert.match(text, /Never change a role's model on your own: only the person sets it, in the request or in the approval answer\./);
    assert.match(text, /single-launch escalation in Core Principle 6/);
  });

  it('the approval plan shows the role models table and how to change it', () => {
    const tpl = read('references/delegation-templates.md');
    assert.match(tpl, /### Role Models \(from the doctor\)/);
    assert.match(tpl, /\| Role \| Model \| Effort \| Source \| Launch Model \|/);
    assert.match(tpl, /answer with `role=model`/);
  });

  it('harness notes say how to pass a launch model on each harness', () => {
    const claude = fs.readFileSync(path.join(ROOT, 'src', 'harness-notes', 'claude', 'orchestrator.md'), 'utf8');
    assert.match(claude, /`model` takes `sonnet`, `opus`, `haiku` or `fable`/);
    assert.match(claude, /CLAUDE_CODE_SUBAGENT_MODEL_FORCE/);
    for (const name of ['orchestrator', 'security-audit', 'proofstack']) {
      const agy = fs.readFileSync(path.join(ROOT, 'src', 'harness-notes', 'antigravity', `${name}.md`), 'utf8');
      assert.match(agy, /launch model/, `antigravity ${name}`);
    }
  });
});

describe('Portable guard rules in the skill text (ADR 005, increment 3)', () => {
  const ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
  const text = (/** @type {string[]} */ ...rel) => fs.readFileSync(path.join(ROOT, ...rel), 'utf8').replace(/\r\n/g, '\n');

  it('names the declared-roles, owned-files and launch-model rules where the guard runs', () => {
    const skill = text('src', 'skills', 'orchestrator', 'SKILL.md');
    assert.match(skill, /or a role this run's preflight did not declare/);
    assert.match(skill, /an `implementer` launch whose brief has no Owned Files list/);
    assert.match(skill, /sets each launch to the model the doctor's table gives its role; a single escalation above it is kept/);
    const notes = text('src', 'harness-notes', 'claude', 'orchestrator.md');
    assert.match(notes, /written as in the Implementer Brief template/);
    assert.match(notes, /A launch above it is kept, as the single-launch escalation/);
    assert.doesNotMatch(notes, /Subagents are never blocked/);
    assert.match(text('src', 'skills', 'proofstack', 'SKILL.md'), /`worker-lite` edits outside `ownedFiles` or to a law file/);
  });
});

describe('Limits and token controls in the skill text (ADR 005, increment 4)', () => {
  const ROOT = path.resolve(SKILL_DIR, '..', '..', '..');
  const text = (/** @type {string[]} */ ...rel) => fs.readFileSync(path.join(ROOT, ...rel), 'utf8').replace(/\r\n/g, '\n');

  it('writes the repo map only when no slice can be located, and names it in the explorer brief', () => {
    const skill = text('src', 'skills', 'orchestrator', 'SKILL.md');
    assert.match(skill, /run `node skills\/orchestrator\/scripts\/repo-map\.mjs --out \.bibman\/repo-map\.md` once/);
    assert.match(skill, /Do not read it yourself\. Name it in the Explorer Briefs whose slice is not located/);
    assert.match(skill, /only when you cannot name the folders or files a slice covers/);
    assert.match(skill, /`repo-map\.mjs`/);
    assert.match(text('src', 'skills', 'orchestrator', 'references', 'delegation-templates.md'), /## Start Here\n<Only when the slice is not located[^\n]*\nRead `\.bibman\/repo-map\.md` first/);
  });

  it('tells the coordinator what a turn limit stop looks like and what skipped instructions mean', () => {
    for (const skill of ['orchestrator', 'proofstack', 'security-audit']) {
      assert.match(text('src', 'harness-notes', 'claude', `${skill}.md`), /stops without a report, and the notification says `stopped at its N-turn limit`/, skill);
    }
    assert.match(text('src', 'harness-notes', 'claude', 'orchestrator.md'), /`explorer` and `verifier` skip the project's `CLAUDE\.md` \(`omitClaudeMd`\)/);
  });
});
