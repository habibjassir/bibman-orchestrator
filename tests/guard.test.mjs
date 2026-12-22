import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as core from '../src/hooks/guard-core.mjs';
import * as claude from '../src/hooks/claude-hook.mjs';
import * as agy from '../src/hooks/antigravity-hook.mjs';
import { loadRunModels } from '../src/doctor/doctor.mjs';

const NOW = Date.parse('2026-12-13T08:00:00Z');
const STARTED = '2026-12-13T07:00:00.000Z';
const ROLES = ['explorer', 'implementer', 'reviewer', 'verifier', 'lawgiver', 'worker-lite', 'formal-auditor'];
const BRIEF = [
  'You are executing Work Unit `WU-1` as part of an approved multi-agent plan.',
  '',
  '## File Ownership Boundary (STRICT)',
  '- **Owned Files (you MAY create or edit ONLY these):**',
  '  - `src/math.mjs`',
  '  - `test/math.test.mjs`',
  '- **Reference Files (READ-ONLY — do NOT modify):**',
  '  - `src/format.mjs:1-5` — style'
].join('\n');

/** @param {Partial<import('../src/hooks/guard-core.mjs').RunMarker>} [over] */
const marker = (over = {}) => ({ sessionId: 's1', roles: ['explorer', 'implementer', 'reviewer'], startedAt: STARTED, projectDir: '/p', ...over });
/** @param {Partial<import('../src/hooks/guard-core.mjs').GuardContext>} [over] */
const ctx = (over = {}) => ({ harness: /** @type {const} */ ('claude'), marker: marker(), installedRoles: ROLES, pluginName: 'bibman-orchestrator', now: NOW, ...over });
/** @param {Partial<import('../src/hooks/guard-core.mjs').GuardCall>} over */
const call = (over) => /** @type {import('../src/hooks/guard-core.mjs').GuardCall} */ ({ sessionId: 's1', cwd: '/p', caller: 'coordinator', callerRole: null, kind: 'other', ...over });
const launch = (/** @type {string} */ role, /** @type {Partial<import('../src/hooks/guard-core.mjs').GuardCall>} */ over = {}) =>
  call({ kind: 'launch', agentType: `bibman-orchestrator:${role}`, brief: role === 'implementer' ? BRIEF : 'Review the diff.', ...over });

/** @type {string[]} */
const temps = [];
afterEach(() => {
  while (temps.length) fs.rmSync(/** @type {string} */ (temps.pop()), { recursive: true, force: true });
});
const tmp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-guard-'));
  temps.push(dir);
  return dir;
};

describe('guard core — declared roles (ADR 005, C1)', () => {
  it('denies a launch of an installed role the preflight did not declare', () => {
    const d = core.decide(launch('verifier'), ctx());
    assert.equal(d.action, 'deny');
    assert.match(/** @type {any} */ (d).reason, /"verifier" was not declared in this run's doctor preflight \(explorer, implementer, reviewer\)/);
    assert.match(/** @type {any} */ (d).reason, /Run the doctor again with every role of the run/);
    assert.equal(core.decide(launch('reviewer'), ctx()).action, 'allow');
  });

  it('a second preflight in the run adds its roles and keeps the run', () => {
    const d = core.decide(call({ kind: 'shell', command: 'node /x/scripts/doctor.mjs --roles verifier --json' }), ctx());
    assert.equal(d.action, 'start');
    const m = /** @type {any} */ (d).marker;
    assert.deepEqual(m.roles, ['explorer', 'implementer', 'reviewer', 'verifier']);
    assert.equal(m.startedAt, STARTED);
    assert.equal(m.projectDir, '/p');
  });

  it('records the project folder the doctor reads: --project, else the last cd, else the session folder', () => {
    const start = (/** @type {string} */ command, cwd = 'C:\\work\\repo') =>
      /** @type {any} */ (core.decide(call({ kind: 'shell', command, cwd }), ctx({ marker: null }))).marker.projectDir;
    assert.equal(start('node "C:/plug/scripts/doctor.mjs" --roles implementer --json'), 'C:/work/repo');
    assert.equal(start('cd "C:/work/other" && node "C:/plug/scripts/doctor.mjs" --roles implementer'), 'C:/work/other');
    assert.equal(start('node d/doctor.mjs --roles implementer --project ../app'), 'C:/work/repo/../app');
    assert.equal(start('node d/doctor.mjs --project "D:/app" --roles implementer'), 'D:/app');
  });
});

describe('guard core — model per launch (ADR 005, C2)', () => {
  const table = {
    implementer: { model: 'opus', launchModel: 'opus' },
    reviewer: { model: 'sonnet', launchModel: null },
    explorer: { model: 'haiku', launchModel: 'haiku' },
    lawgiver: { model: 'inherit', launchModel: null }
  };
  const m = marker({ roles: ['explorer', 'implementer', 'reviewer', 'lawgiver'] });

  it('sets the table model on a launch that names none, and leaves a matching launch alone', () => {
    const d = /** @type {any} */ (core.decide(launch('implementer'), ctx({ marker: m, table })));
    assert.equal(d.action, 'rewrite');
    assert.equal(d.model, 'opus');
    assert.match(d.reason, /"implementer" runs on "opus" in this run/);
    assert.equal(core.decide(launch('implementer', { model: 'opus' }), ctx({ marker: m, table })).action, 'allow');
    // A bundle row with no launch model: a launch without a model runs on the agent file's model.
    assert.equal(core.decide(launch('reviewer'), ctx({ marker: m, table })).action, 'allow');
  });

  it('rewrites a lower or unknown launch model, and allows one escalation above the table', () => {
    const down = /** @type {any} */ (core.decide(launch('reviewer', { model: 'haiku' }), ctx({ marker: m, table })));
    assert.deepEqual([down.action, down.model], ['rewrite', 'sonnet']);
    const fullId = /** @type {any} */ (core.decide(launch('explorer', { model: 'claude-sonnet-5-5' }), ctx({ marker: m, table })));
    assert.deepEqual([fullId.action, fullId.model], ['rewrite', 'haiku']);
    assert.equal(core.decide(launch('reviewer', { model: 'opus' }), ctx({ marker: m, table })).action, 'allow', 'escalation (Core Principle 6)');
  });

  it('removes the model from a launch of a role whose table model is not a launch alias (inherit, full id)', () => {
    const d = /** @type {any} */ (core.decide(launch('lawgiver', { model: 'haiku' }), ctx({ marker: m, table })));
    assert.deepEqual([d.action, d.model], ['rewrite', null]);
    assert.match(d.reason, /model was removed/);
  });

  it('leaves the model alone when the table has no row for the role or there is no table', () => {
    const m2 = marker({ roles: ['explorer', 'implementer', 'reviewer', 'verifier'] });
    assert.equal(core.decide(launch('verifier', { model: 'haiku' }), ctx({ marker: m2, table })).action, 'allow');
    assert.equal(core.decide(launch('reviewer', { model: 'haiku' }), ctx({ table: null })).action, 'allow');
  });

  it('uses the Antigravity model names on Antigravity', () => {
    const agyTable = { implementer: { model: 'pro', launchModel: 'pro' }, reviewer: { model: 'flash', launchModel: null } };
    const c = ctx({ harness: 'antigravity', table: agyTable });
    const d = /** @type {any} */ (core.decide(launch('implementer', { brief: '' }), c));
    assert.deepEqual([d.action, d.model], ['rewrite', 'pro']);
    assert.equal(core.decide(launch('reviewer', { model: 'pro' }), c).action, 'allow', 'escalation');
    assert.equal(/** @type {any} */ (core.decide(launch('reviewer', { model: 'flash_lite' }), c)).model, 'flash');
  });
});

describe('guard core — owned files (ADR 005, C3)', () => {
  it('reads the Owned Files of a brief written from the implementer template', () => {
    assert.deepEqual(core.ownedFilesFromBrief(BRIEF), ['src/math.mjs', 'test/math.test.mjs']);
    assert.deepEqual(core.ownedFilesFromBrief('## Owned Files\n  - src/a.ts\n  - `src/b.ts`\nNext'), ['src/a.ts', 'src/b.ts']);
    assert.equal(core.ownedFilesFromBrief('Edit src/a.ts please.'), null);
    // Live G1: a free-text brief with an unindented list was denied, which cost a relaunch.
    assert.deepEqual(core.ownedFilesFromBrief('Owned Files:\n- src/math.mjs\n- test/math.test.mjs\n\nReference Files: package.json'), ['src/math.mjs', 'test/math.test.mjs']);
    assert.deepEqual(core.ownedFilesFromBrief('**Owned Files:**\n\n- `src/a.ts` — the parser\n- src/b.ts — its test\n- **Reference Files:**\n  - `x.ts`'), ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(core.ownedFilesFromBrief('Owned Files: `src/a.ts`, `src/a.test.ts`'), ['src/a.ts', 'src/a.test.ts']);
    assert.equal(core.ownedFilesFromBrief('Owned Files: see below\nNothing listed.'), null);
    assert.equal(core.ownedFilesFromBrief('- **Owned Files:**\n  - `<path/to/owned-file-1>`'), null, 'template placeholders are not files');
  });

  it('denies an implementer launch whose brief lists no Owned Files, and records the ones it lists', () => {
    const bad = /** @type {any} */ (core.decide(launch('implementer', { brief: 'Add clamp to src/math.mjs.' }), ctx()));
    assert.equal(bad.action, 'deny');
    assert.match(bad.reason, /has no Owned Files list/);
    const ok = /** @type {any} */ (core.decide(launch('implementer'), ctx()));
    assert.equal(ok.action, 'allow');
    assert.deepEqual(ok.marker.ownedFiles, ['src/math.mjs', 'test/math.test.mjs']);
    const again = /** @type {any} */ (core.decide(launch('implementer'), ctx({ marker: marker({ ownedFiles: ['src/math.mjs', 'test/math.test.mjs'] }) })));
    assert.equal(again.marker, undefined, 'nothing new to record');
  });

  it('keeps implementer edits inside the recorded Owned Files, in the project or in a worktree', () => {
    const c = ctx({ marker: marker({ ownedFiles: ['src/math.mjs'] }) });
    const edit = (/** @type {string} */ p) => core.decide(call({ caller: 'subagent', callerRole: 'implementer', kind: 'edit', path: p }), c);
    assert.equal(edit('C:\\p\\src\\math.mjs').action, 'allow');
    assert.equal(edit('C:/p/.claude/worktrees/wu-1/src/math.mjs').action, 'allow');
    assert.equal(edit('C:/p/.bibman/reports/WU-1.md').action, 'allow', 'reports');
    const out = /** @type {any} */ (edit('C:/p/src/format.mjs'));
    assert.equal(out.action, 'deny');
    assert.match(out.reason, /not in the Owned Files of this run's implementer briefs/);
    assert.equal(edit('C:/p/src/notmath.mjs').action, 'deny', 'a suffix of a file name is not a match');
    assert.equal(edit('C:/p/mysrc/math.mjs').action, 'deny', 'a suffix of a folder name is not a match');
    // Without recorded Owned Files (a run started by an older hook), edits are allowed.
    assert.equal(core.decide(call({ caller: 'subagent', callerRole: 'implementer', kind: 'edit', path: 'x.js' }), ctx()).action, 'allow');
  });

  it('keeps worker-lite edits inside the manifest ownedFiles and out of its lawFiles', () => {
    const c = ctx({ manifests: [{ ownedFiles: ['src/fix.ts'], lawFiles: ['test/fix.law.test.ts'] }] });
    const edit = (/** @type {string} */ p) => /** @type {any} */ (core.decide(call({ caller: 'subagent', callerRole: 'worker-lite', kind: 'edit', path: p }), c));
    assert.equal(edit('/p/src/fix.ts').action, 'allow');
    assert.match(edit('/p/test/fix.law.test.ts').reason, /frozen law file/);
    assert.match(edit('/p/src/other.ts').reason, /not in the frozen manifest's ownedFiles/);
    // lawgiver and read-only roles are not limited here.
    assert.equal(core.decide(call({ caller: 'subagent', callerRole: 'lawgiver', kind: 'edit', path: '/p/test/fix.law.test.ts' }), c).action, 'allow');
  });
});

describe('Claude Code adapter — files and output', () => {
  /** @param {string} pluginRoot */
  const writePlugin = (pluginRoot) => {
    fs.mkdirSync(path.join(pluginRoot, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bibman-orchestrator' }));
    for (const r of ROLES) fs.writeFileSync(path.join(pluginRoot, 'agents', `${r}.md`), '---\nname: x\n---\n');
  };

  it('starts a run with the project folder, rewrites the launch model from a fresh table, and records Owned Files', () => {
    const pluginRoot = tmp();
    const data = tmp();
    const project = tmp();
    writePlugin(pluginRoot);
    const env = { CLAUDE_PLUGIN_DATA: data };
    const run = (/** @type {object} */ input, now = NOW) => claude.handle(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's9', cwd: project, ...input }), { env, now, pluginRoot });

    assert.equal(run({ tool_name: 'Bash', tool_input: { command: 'node "C:/plug/scripts/doctor.mjs" --roles implementer,reviewer --json' } }), null);
    const markerFile = path.join(data, 'runs', 's9.json');
    const saved = JSON.parse(fs.readFileSync(markerFile, 'utf8'));
    assert.equal(path.resolve(saved.projectDir), path.resolve(project));

    // A table older than the run does not apply.
    fs.mkdirSync(path.join(project, '.bibman'), { recursive: true });
    const table = (/** @type {string} */ writtenAt) =>
      fs.writeFileSync(
        path.join(project, '.bibman', 'models.resolved.json'),
        JSON.stringify({ schemaVersion: '1.0', writtenAt, harness: 'claude', roles: { implementer: { model: 'opus', launchModel: 'opus' }, reviewer: { model: 'sonnet', launchModel: null } } })
      );
    table('2026-01-01T00:00:00.000Z');
    const launchInput = { tool_name: 'Agent', tool_input: { subagent_type: 'bibman-orchestrator:implementer', description: 'WU-1', prompt: BRIEF } };
    assert.equal(run(launchInput), null);

    table(new Date(NOW).toISOString());
    const out = JSON.parse(/** @type {string} */ (run(launchInput)));
    assert.equal(out.hookSpecificOutput.permissionDecision, 'allow');
    assert.deepEqual(out.hookSpecificOutput.updatedInput, { ...launchInput.tool_input, model: 'opus' });
    assert.deepEqual(JSON.parse(fs.readFileSync(markerFile, 'utf8')).ownedFiles, ['src/math.mjs', 'test/math.test.mjs']);

    // The implementer's own edit outside its Owned Files is denied at edit time.
    const denied = JSON.parse(
      /** @type {string} */ (run({ agent_id: 'a1', agent_type: 'bibman-orchestrator:implementer', tool_name: 'Edit', tool_input: { file_path: path.join(project, 'src', 'format.mjs') } }))
    );
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(run({ agent_id: 'a1', agent_type: 'bibman-orchestrator:implementer', tool_name: 'Edit', tool_input: { file_path: path.join(project, 'src', 'math.mjs') } }), null);
  });

  it('reads only the manifests frozen during the run, and removes a launch model when the table says so', () => {
    const pluginRoot = tmp();
    const data = tmp();
    const project = tmp();
    writePlugin(pluginRoot);
    const env = { CLAUDE_PLUGIN_DATA: data };
    fs.mkdirSync(path.join(data, 'runs'), { recursive: true });
    fs.writeFileSync(
      path.join(data, 'runs', 's8.json'),
      JSON.stringify({ sessionId: 's8', roles: ['lawgiver', 'worker-lite'], startedAt: STARTED, projectDir: project })
    );
    fs.mkdirSync(path.join(project, '.proofstack'), { recursive: true });
    const manifest = (/** @type {string} */ name, /** @type {string} */ createdAt, /** @type {string} */ law) =>
      fs.writeFileSync(path.join(project, '.proofstack', name), JSON.stringify({ createdAt, ownedFiles: ['src/fix.ts'], lawFiles: [{ path: law, sha256: 'x' }] }));
    manifest('old.laws.json', '2026-01-01T00:00:00.000Z', 'src/fix.ts');
    manifest('t1.laws.json', '2026-12-13T07:30:00.000Z', 'test/law.test.ts');
    assert.deepEqual(claude.readRunManifests(JSON.parse(fs.readFileSync(path.join(data, 'runs', 's8.json'), 'utf8'))), [
      { ownedFiles: ['src/fix.ts'], lawFiles: ['test/law.test.ts'] }
    ]);
    const run = (/** @type {object} */ input) => claude.handle(JSON.stringify({ session_id: 's8', cwd: project, ...input }), { env, now: NOW, pluginRoot });
    const edit = (/** @type {string} */ rel) => run({ agent_id: 'w1', agent_type: 'bibman-orchestrator:worker-lite', tool_name: 'Write', tool_input: { file_path: path.join(project, rel) } });
    assert.equal(edit('src/fix.ts'), null, 'the old manifest listed it as a law file, but it is not from this run');
    assert.match(/** @type {string} */ (edit('test/law.test.ts')), /frozen law file/);

    fs.mkdirSync(path.join(project, '.bibman'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.bibman', 'models.resolved.json'),
      JSON.stringify({ schemaVersion: '1.0', writtenAt: new Date(NOW).toISOString(), harness: 'claude', roles: { lawgiver: { model: 'inherit', launchModel: null } } })
    );
    const out = JSON.parse(/** @type {string} */ (run({ tool_name: 'Agent', tool_input: { subagent_type: 'bibman-orchestrator:lawgiver', prompt: 'x', model: 'haiku' } })));
    assert.equal('model' in out.hookSpecificOutput.updatedInput, false);
  });
});

describe('Antigravity adapter (ADR 005, H1 confirmed)', () => {
  it('normalizes invoke_subagent, run_command and edits, distinguishing coordinator from subagents via rootConversationId', () => {
    const coord = agy.normalize({
      conversationId: 'c1',
      rootConversationId: 'c1',
      toolCall: { name: 'invoke_subagent', args: { TypeName: 'implementer', Role: 'WU-1', Model: 'flash', Prompt: 'do work' } }
    });
    assert.deepEqual([coord.kind, coord.agentType, coord.model, coord.caller, coord.sessionId], ['launch', 'implementer', 'flash', 'coordinator', 'c1']);

    const sub = agy.normalize({
      conversationId: 'sub1',
      rootConversationId: 'c1',
      toolCall: { name: 'edit_file', args: { Path: 'src/a.ts' } }
    });
    assert.deepEqual([sub.kind, sub.path, sub.caller, sub.sessionId], ['edit', 'src/a.ts', 'subagent', 'c1']);

    const legacy = agy.normalize({
      conversationId: 'c2',
      toolCall: { name: 'write_file', args: { TargetFile: 'b.ts' } }
    });
    assert.deepEqual([legacy.kind, legacy.path, legacy.caller, legacy.sessionId], ['edit', 'b.ts', 'unknown', 'c2']);
    assert.equal(agy.normalize({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }).command, 'git status');
  });

  it('resolves runsDir from BIBMAN_RUNS_DIR, then PLUGIN_DATA/runs, then the temp folder', () => {
    assert.equal(agy.runsDir({ BIBMAN_RUNS_DIR: '/r', PLUGIN_DATA: '/d' }), '/r');
    assert.equal(agy.runsDir({ PLUGIN_DATA: '/d' }), path.join('/d', 'runs'));
    assert.match(agy.runsDir({}), /bibman-runs-antigravity$/);
  });

  it('maps decisions to Antigravity output: deny, overwrite of Model, and deny when the model must be removed', () => {
    assert.deepEqual(agy.toOutput({ action: 'deny', reason: 'no' }), { decision: 'deny', reason: 'no' });
    assert.deepEqual(agy.toOutput({ action: 'rewrite', model: 'pro', reason: 'r' }), { decision: 'allow', reason: 'r', overwrite: { Model: 'pro' } });
    assert.equal(/** @type {any} */ (agy.toOutput({ action: 'rewrite', model: null, reason: 'r.' })).decision, 'deny');
    assert.equal(agy.toOutput({ action: 'allow' }), null);
  });

  it('runs a whole run: start, undeclared role, model overwrite, coordinator scope, subagent pass-through, end', () => {
    const pluginRoot = tmp();
    const data = tmp();
    const project = tmp();
    fs.mkdirSync(path.join(pluginRoot, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(pluginRoot, 'plugin.json'), JSON.stringify({ name: 'bibman-orchestrator' }));
    for (const r of ROLES) fs.writeFileSync(path.join(pluginRoot, 'agents', `${r}.md`), '---\nname: x\n---\n');
    const env = { PLUGIN_DATA: data };
    const coord = (/** @type {object} */ toolCall) =>
      agy.handle(JSON.stringify({ conversationId: 'c1', rootConversationId: 'c1', cwd: project, hookEventName: 'PreToolUse', toolCall }), { env, now: NOW, pluginRoot });
    const sub = (/** @type {object} */ toolCall) =>
      agy.handle(JSON.stringify({ conversationId: 'sub1', rootConversationId: 'c1', cwd: project, hookEventName: 'PreToolUse', toolCall }), { env, now: NOW, pluginRoot });

    assert.equal(coord({ name: 'run_command', args: { CommandLine: 'node scripts/doctor.mjs --roles implementer,reviewer --json' } }), null);
    fs.mkdirSync(path.join(project, '.bibman'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.bibman', 'models.resolved.json'),
      JSON.stringify({ schemaVersion: '1.0', writtenAt: new Date(NOW).toISOString(), harness: 'antigravity', roles: { implementer: { model: 'pro', launchModel: 'pro' } } })
    );

    assert.match(/** @type {string} */ (coord({ name: 'invoke_subagent', args: { TypeName: 'verifier' } })), /was not declared/);
    assert.deepEqual(JSON.parse(/** @type {string} */ (coord({ name: 'invoke_subagent', args: { TypeName: 'implementer', Model: 'flash' } }))).overwrite, { Model: 'pro' });

    // Coordinator edits outside .bibman/ and coordinator git/gh are denied.
    assert.equal(JSON.parse(/** @type {string} */ (coord({ name: 'edit_file', args: { Path: path.join(project, 'src', 'a.ts') } }))).decision, 'deny');
    assert.equal(coord({ name: 'write_file', args: { Path: path.join(project, '.bibman', 'plan.md') } }), null);
    assert.equal(JSON.parse(/** @type {string} */ (coord({ name: 'run_command', args: { CommandLine: 'git status' } }))).decision, 'deny');

    // Subagents (rootConversationId !== conversationId) are not blocked by coordinator rules.
    assert.equal(sub({ name: 'edit_file', args: { Path: path.join(project, 'src', 'a.ts') } }), null);
    assert.equal(sub({ name: 'run_command', args: { CommandLine: 'git status' } }), null);

    // Without rootConversationId (caller unknown), coordinator-only rules fall back to allow.
    const unknown = agy.handle(
      JSON.stringify({ conversationId: 'c1', cwd: project, toolCall: { name: 'write_file', args: { Path: 'src/a.ts' } } }),
      { env, now: NOW, pluginRoot }
    );
    assert.equal(unknown, null);

    assert.equal(coord({ name: 'run_command', args: { CommandLine: 'node scripts/doctor.mjs --end-run' } }), null);
    assert.equal(coord({ name: 'invoke_subagent', args: { TypeName: 'general-purpose' } }), null, 'no run, no rule');
    assert.equal(coord({ name: 'run_command', args: { CommandLine: 'git status' } }), null, 'no run, no rule');
  });

  it('accepts UTF-8 BOM in .bibman/models.json and .bibman/models.resolved.json (Windows PowerShell finding)', () => {
    const project = tmp();
    fs.mkdirSync(path.join(project, '.bibman'), { recursive: true });
    fs.writeFileSync(
      path.join(project, '.bibman', 'models.json'),
      '\uFEFF' + JSON.stringify({ schemaVersion: '1.0', roles: { implementer: { model: 'flash' } } }),
      'utf8'
    );
    const loaded = loadRunModels(project);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.config?.roles.implementer, 'flash');

    fs.writeFileSync(
      path.join(project, '.bibman', 'models.resolved.json'),
      '\uFEFF' + JSON.stringify({ schemaVersion: '1.0', writtenAt: new Date(NOW).toISOString(), harness: 'antigravity', roles: { implementer: { model: 'flash', launchModel: 'flash' } } }),
      'utf8'
    );
    const table = claude.readRunTable({ sessionId: 's1', roles: ['implementer'], startedAt: STARTED, projectDir: project }, 'antigravity');
    assert.equal(table?.implementer.model, 'flash');
  });
});
