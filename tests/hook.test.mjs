import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as hook from '../src/hooks/claude-hook.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.resolve(__dirname, '..', 'src', 'hooks', 'claude-hook.mjs');
const ROLES = ['explorer', 'implementer', 'reviewer', 'verifier'];
const NOW = Date.parse('2026-12-12T08:00:00Z');
const marker = { sessionId: 's1', roles: ['implementer', 'reviewer'], startedAt: '2026-12-12T07:00:00.000Z' };
const ctx = (m = marker) => ({ marker: m, installedRoles: ROLES, pluginName: 'bibman-orchestrator', now: NOW });

/** @type {string[]} */
const temps = [];
afterEach(() => {
  while (temps.length) fs.rmSync(/** @type {string} */ (temps.pop()), { recursive: true, force: true });
});

describe('claude-hook.mjs — decisions (ADR 003, decision E)', () => {
  it('starts a run on the coordinator doctor preflight with --roles, and ends it with --end-run', () => {
    const start = hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'node "/p/scripts/doctor.mjs" --roles explorer,implementer --json' } }, ctx(null));
    assert.equal(start.action, 'start');
    assert.deepEqual(start.marker.roles, ['explorer', 'implementer']);
    assert.equal(start.marker.sessionId, 's1');
    assert.equal(hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'node /p/scripts/doctor.mjs --end-run' } }, ctx()).action, 'end');
    // A subagent running the doctor does not start a run.
    assert.equal(hook.decide({ session_id: 's1', agent_id: 'a1', tool_name: 'Bash', tool_input: { command: 'node doctor.mjs --roles x' } }, ctx(null)).action, 'allow');
    // Text that only mentions the doctor does not start or end a run.
    for (const command of [
      "python - <<'EOF'\nprint('node doctor.mjs --roles explorer,implementer')\nEOF",
      'echo "doctor.mjs --roles explorer"',
      // Live finding: writing a test file through a heredoc started a run, because one of its lines was a command.
      "cat > t.mjs <<'EOF'\ncd x; node /p/doctor.mjs --roles implementer\nnode /p/doctor.mjs --end-run\nEOF",
      "@'\nnode /p/doctor.mjs --roles implementer\n'@ | Set-Content t.md",
      'grep -n "doctor.mjs --end-run" SKILL.md'
    ]) {
      assert.equal(hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command } }, ctx(null)).action, 'allow', command);
    }
    assert.equal(
      hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'P="C:/p"; node "$P/scripts/doctor.mjs" --roles implementer --json 2>&1 | head -5' } }, ctx(null)).action,
      'start'
    );
    assert.equal(
      hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: "cat > a.json <<'EOF'\n{}\nEOF\nnode /p/doctor.mjs --roles implementer" } }, ctx(null)).action,
      'start',
      'a real preflight after a heredoc still starts the run'
    );
    // git chained to the preflight is denied: the run starts with that command.
    const chained = hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'node d/doctor.mjs --roles implementer; git commit -m x' } }, ctx(null));
    assert.equal(chained.action, 'deny');
    assert.match(chained.reason, /starts an orchestration run and also runs git or gh/);
    // git chained to the end of a run is allowed: the run is over.
    assert.equal(hook.decide({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'node d/doctor.mjs --end-run; git status --short' } }, ctx()).action, 'end');
    // An unsafe session id never becomes a file name.
    assert.equal(hook.decide({ session_id: '../x', tool_name: 'Bash', tool_input: { command: 'node doctor.mjs --roles x' } }, ctx(null)).action, 'allow');
  });

  it('allows everything when no run is active or the run expired', () => {
    assert.equal(hook.decide({ tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }, ctx(null)).action, 'allow');
    const old = { ...marker, startedAt: new Date(NOW - hook.RUN_TTL_MS - 1000).toISOString() };
    assert.equal(hook.decide({ tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }, ctx(old)).action, 'allow');
  });

  it('blocks launching an agent type that is not one of the plugin roles', () => {
    const gp = hook.decide({ tool_name: 'Agent', tool_input: { subagent_type: 'general-purpose' } }, ctx());
    assert.equal(gp.action, 'deny');
    assert.match(gp.reason, /"general-purpose" is not one of this plugin's roles/);
    assert.match(gp.reason, /Never fall back to a built-in agent type/);
    assert.equal(hook.decide({ tool_name: 'Agent', tool_input: {} }, ctx()).action, 'deny', 'a launch without a type is general-purpose');
    assert.equal(hook.decide({ tool_name: 'Agent', tool_input: { subagent_type: 'Explore' } }, ctx()).action, 'deny');
    assert.equal(hook.decide({ tool_name: 'Agent', tool_input: { subagent_type: 'bibman-orchestrator:reviewer' } }, ctx()).action, 'allow');
    assert.equal(hook.decide({ tool_name: 'Task', tool_input: { subagent_type: 'reviewer' } }, ctx()).action, 'allow', 'a declared role, bare name');
  });

  it('blocks coordinator edits outside .bibman/, never subagent edits', () => {
    const edit = hook.decide({ tool_name: 'Edit', tool_input: { file_path: 'C:\\repo\\src\\a.js' } }, ctx());
    assert.equal(edit.action, 'deny');
    assert.match(edit.reason, /send the edit to an implementer/);
    assert.match(edit.reason, /doctor\.mjs --end-run/);
    assert.equal(hook.decide({ tool_name: 'Write', tool_input: { file_path: 'C:\\repo\\.bibman\\ship.json' } }, ctx()).action, 'allow');
    assert.equal(hook.decide({ tool_name: 'Write', tool_input: { file_path: 'src/x.bibman/a.js' } }, ctx()).action, 'deny');
    assert.equal(
      hook.decide({ agent_id: 'a1', agent_type: 'bibman-orchestrator:implementer', tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }, ctx()).action,
      'allow'
    );
  });

  it('blocks git and gh typed by the coordinator, but not the ship script or subagents', () => {
    for (const command of ['git status', 'cd repo && git commit -m x', 'gh pr create --base develop', 'X=1; git push', 'git.exe log']) {
      assert.equal(hook.decide({ tool_name: 'Bash', tool_input: { command } }, ctx()).action, 'deny', command);
    }
    for (const command of ['node skills/orchestrator/scripts/ship.mjs ship --spec .bibman/ship.json --json', 'npm test 2>&1 | tail -20', 'node legit.mjs --digit 1']) {
      assert.equal(hook.decide({ tool_name: 'Bash', tool_input: { command } }, ctx()).action, 'allow', command);
    }
    assert.equal(hook.decide({ agent_id: 'r1', tool_name: 'Bash', tool_input: { command: 'git diff' } }, ctx()).action, 'allow');
    assert.equal(hook.runsGit('echo "git is fine in text"'), false);
  });

  it('covers the PowerShell tool of Claude Code on Windows', () => {
    const ps = (/** @type {string} */ command, c = ctx(), extra = {}) => hook.decide({ session_id: 's1', cwd: 'C:\\repo', tool_name: 'PowerShell', tool_input: { command }, ...extra }, c);
    for (const command of [
      'node "C:/p/scripts/doctor.mjs" --roles implementer --json',
      '& node "C:/p/scripts/doctor.mjs" --roles implementer',
      "$B = 'C:/p'; node \"$B/scripts/doctor.mjs\" --roles implementer"
    ]) {
      assert.equal(ps(command, ctx(null)).action, 'start', command);
    }
    const started = /** @type {any} */ (ps('Set-Location -LiteralPath "D:/app"; node C:/p/doctor.mjs --roles implementer', ctx(null)));
    assert.equal(started.marker.projectDir, 'D:/app');
    assert.equal(ps('node C:/p/doctor.mjs --end-run').action, 'end');
    for (const command of ['git status', '& git commit -m x', '& "C:\\Program Files\\Git\\cmd\\git.exe" push', '$out = git log', 'npm test; if ($?) { 1 }; Git status', '/usr/bin/git status']) {
      assert.equal(ps(command).action, 'deny', command);
    }
    for (const command of ['npm test | Select-Object -Last 20', '$x = "git status"', 'Get-Content notes/git.md', 'node skills/orchestrator/scripts/ship.mjs push --spec .bibman/ship.json']) {
      assert.equal(ps(command).action, 'allow', command);
    }
    assert.equal(ps('git diff', ctx(), { agent_id: 'r1' }).action, 'allow');
  });
});

describe('claude-hook.mjs — process behavior', () => {
  function plugin() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-hook-'));
    temps.push(root);
    const pluginRoot = path.join(root, 'plugin');
    fs.mkdirSync(path.join(pluginRoot, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(pluginRoot, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'bibman-orchestrator' }));
    for (const r of ROLES) fs.writeFileSync(path.join(pluginRoot, 'agents', `${r}.md`), '---\nname: x\n---\n');
    const project = path.join(root, 'project');
    fs.mkdirSync(project);
    const data = path.join(root, 'plugin-data');
    return { pluginRoot, project, data };
  }
  /** @param {string} stdin @param {{ pluginRoot: string, project: string, data: string }} p */
  const runHook = (stdin, p) =>
    spawnSync(process.execPath, [HOOK], {
      input: stdin,
      encoding: 'utf8',
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: p.pluginRoot, CLAUDE_PROJECT_DIR: p.project, CLAUDE_PLUGIN_DATA: p.data }
    });

  it('stores the run per session outside the project, denies with the documented JSON, and removes the run at the end', () => {
    const p = plugin();
    const base = { session_id: 'sess-1', hook_event_name: 'PreToolUse' };
    const start = runHook(JSON.stringify({ ...base, tool_name: 'Bash', tool_input: { command: 'node d/doctor.mjs --roles implementer,reviewer' } }), p);
    assert.equal(start.status, 0);
    const file = hook.markerPath(hook.runsDir({ CLAUDE_PLUGIN_DATA: p.data }), 'sess-1');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).roles, ['implementer', 'reviewer']);
    assert.equal(fs.existsSync(path.join(p.project, '.bibman')), false, 'nothing is written into the project');

    const denied = runHook(JSON.stringify({ ...base, tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }), p);
    assert.equal(denied.status, 0);
    const out = JSON.parse(denied.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny');

    const other = runHook(JSON.stringify({ ...base, session_id: 'sess-2', tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }), p);
    assert.equal(other.stdout.trim(), '', 'another session is not affected');

    runHook(JSON.stringify({ ...base, tool_name: 'Bash', tool_input: { command: 'node d/doctor.mjs --end-run' } }), p);
    assert.equal(fs.existsSync(file), false);
    assert.equal(runHook(JSON.stringify({ ...base, tool_name: 'Edit', tool_input: { file_path: 'src/a.js' } }), p).stdout.trim(), '');
  });

  it('keeps run files in the plugin data folder, or the system temp folder without one', () => {
    assert.equal(hook.runsDir({ CLAUDE_PLUGIN_DATA: path.join('d', 'data') }), path.join('d', 'data', 'runs'));
    assert.equal(hook.runsDir({}), path.join(os.tmpdir(), 'bibman-runs'));
  });

  it('never breaks the session: bad input or other events are let through with exit 0', () => {
    const p = plugin();
    for (const stdin of ['not json', '', JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: 'Edit' })]) {
      const res = runHook(stdin, p);
      assert.equal(res.status, 0);
      assert.equal(res.stdout.trim(), '');
    }
  });
});
