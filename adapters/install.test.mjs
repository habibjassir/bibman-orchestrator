import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as installer from './install.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INSTALL_CLI = path.join(__dirname, 'install.mjs');

/** @type {string[]} */
const tempDirs = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeTempDest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofstack-install-'));
  tempDirs.push(dir);
  return dir;
}

/**
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runInstaller(args) {
  const res = spawnSync(process.execPath, [INSTALL_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  });
  if (res.error) throw res.error;
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

describe('Multi-Provider Installer — Unit Tests', () => {
  it('resolveModelTiers resolves preset values, partial overrides, and rejects unknown presets', () => {
    const catalog = installer.loadPresets();
    assert.deepEqual(installer.resolveModelTiers(catalog, 'openai'), {
      highTier: 'gpt-4.1',
      lowTier: 'gpt-4.1-mini',
      readOnly: 'gpt-4.1-mini'
    });
    assert.deepEqual(
      installer.resolveModelTiers(catalog, 'default', { lowTier: 'custom-fast' }),
      {
        highTier: 'inherit',
        lowTier: 'custom-fast',
        readOnly: 'sonnet'
      }
    );
    assert.throws(() => installer.resolveModelTiers(catalog, 'nonexistent-preset'));
  });

  it('rewriteAgentFrontmatterModel updates only YAML frontmatter model without altering body', () => {
    const sample = [
      '---',
      'name: worker-lite',
      'model: haiku',
      'maxTurns: 25',
      '---',
      '',
      '# Body',
      'Keep model: haiku mention inside body untouched.'
    ].join('\n');

    const rewritten = installer.rewriteAgentFrontmatterModel(sample, 'gpt-4.1-mini');
    assert.match(rewritten, /^---\nname: worker-lite\nmodel: gpt-4\.1-mini\nmaxTurns: 25\n---/);
    assert.ok(rewritten.endsWith('Keep model: haiku mention inside body untouched.'));
  });

  it('ensureGitignoreEntry appends once and is idempotent across existing entries', () => {
    const created = installer.ensureGitignoreEntry('', '.proofstack/');
    assert.equal(created.changed, true);
    assert.equal(created.content, '.proofstack/\n');

    const appended = installer.ensureGitignoreEntry('node_modules/', '.proofstack/');
    assert.equal(appended.changed, true);
    assert.equal(appended.content, 'node_modules/\n.proofstack/\n');

    const noop = installer.ensureGitignoreEntry('node_modules/\n.proofstack\n', '.proofstack/');
    assert.equal(noop.changed, false);
    assert.equal(noop.content, 'node_modules/\n.proofstack\n');
  });
});

describe('Multi-Provider Installer — CLI Integration Tests', () => {
  it('list-presets --json returns all 6 built-in presets', () => {
    const res = runInstaller(['list-presets', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    for (const name of ['default', 'tiered-strict', 'openai', 'local-oss', 'open-weights', 'abstract']) {
      assert.ok(data.presets[name], `Missing preset ${name}`);
    }
  });

  it('install --target claude --preset openai rewrites agent models and updates .gitignore idempotently', () => {
    const dest = makeTempDest();
    const first = runInstaller(['install', '--dest', dest, '--target', 'claude', '--preset', 'openai', '--json']);
    assert.equal(first.status, 0, first.stderr);
    const firstData = JSON.parse(first.stdout);
    assert.equal(firstData.status, 'INSTALLED');
    assert.equal(firstData.gitignoreUpdated, true);

    const lawgiverMd = fs.readFileSync(path.join(dest, '.claude/agents/lawgiver.md'), 'utf8');
    const workerMd = fs.readFileSync(path.join(dest, '.claude/agents/worker-lite.md'), 'utf8');
    const explorerMd = fs.readFileSync(path.join(dest, '.claude/agents/explorer.md'), 'utf8');
    assert.match(lawgiverMd, /^model: gpt-4\.1$/m);
    assert.match(workerMd, /^model: gpt-4\.1-mini$/m);
    assert.match(explorerMd, /^model: gpt-4\.1-mini$/m);
    assert.ok(fs.existsSync(path.join(dest, '.claude/skills/orchestrator/SKILL.md')));
    assert.ok(fs.existsSync(path.join(dest, '.claude/skills/proofstack/scripts/gate.mjs')));

    const second = runInstaller(['install', '--dest', dest, '--target', 'claude', '--preset', 'openai', '--json']);
    assert.equal(second.status, 0, second.stderr);
    const secondData = JSON.parse(second.stdout);
    assert.equal(secondData.gitignoreUpdated, false);
    assert.equal(fs.readFileSync(path.join(dest, '.gitignore'), 'utf8'), '.proofstack/\n');
  });

  it('install --target open-skills --skills proofstack --preset local-oss --engine ts creates portable .agents layout', () => {
    const dest = makeTempDest();
    const res = runInstaller([
      'install',
      '--dest',
      dest,
      '--target',
      'open-skills',
      '--skills',
      'proofstack',
      '--preset',
      'local-oss',
      '--engine',
      'ts',
      '--json'
    ]);
    assert.equal(res.status, 0, res.stderr);

    assert.ok(fs.existsSync(path.join(dest, '.agents/skills/proofstack/SKILL.md')));
    assert.ok(fs.existsSync(path.join(dest, '.agents/skills/proofstack/scripts/gate.mjs')));
    assert.ok(fs.existsSync(path.join(dest, '.agents/skills/proofstack/scripts/gate.ts')));
    assert.equal(fs.existsSync(path.join(dest, '.agents/skills/orchestrator')), false);

    const roles = JSON.parse(fs.readFileSync(path.join(dest, '.agents/roles.json'), 'utf8'));
    assert.equal(roles.preset, 'local-oss');
    assert.equal(roles.gateEngine.type, 'ts');
    assert.equal(roles.gateEngine.command, 'node .agents/skills/proofstack/scripts/gate.ts');
    assert.equal(roles.roles['lawgiver'].model, 'qwen2.5-coder:32b');
    assert.equal(roles.roles['worker-lite'].model, 'qwen2.5-coder:7b');
    assert.equal(roles.roles['explorer'], undefined);

    const installedGate = spawnSync(
      process.execPath,
      [path.join(dest, '.agents/skills/proofstack/scripts/gate.mjs'), 'profiles', '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(installedGate.status, 0, installedGate.stderr);
  });

  it('install --target dual with custom tier overrides and --engine rust populates both layouts', () => {
    const dest = makeTempDest();
    const res = runInstaller([
      'install',
      '--dest',
      dest,
      '--target',
      'dual',
      '--high-model',
      'custom-h',
      '--low-model',
      'custom-l',
      '--readonly-model',
      'custom-r',
      '--engine',
      'rust',
      '--json'
    ]);
    assert.equal(res.status, 0, res.stderr);

    assert.match(fs.readFileSync(path.join(dest, '.claude/agents/formal-auditor.md'), 'utf8'), /^model: custom-h$/m);
    assert.match(fs.readFileSync(path.join(dest, '.claude/agents/worker-lite.md'), 'utf8'), /^model: custom-l$/m);
    assert.match(fs.readFileSync(path.join(dest, '.claude/agents/verifier.md'), 'utf8'), /^model: custom-r$/m);

    const roles = JSON.parse(fs.readFileSync(path.join(dest, '.agents/roles.json'), 'utf8'));
    assert.equal(roles.gateEngine.type, 'rust');
    assert.equal(roles.gateEngine.command, 'proofstack-gate');
    assert.equal(roles.roles['worker-lite'].model, 'custom-l');
    assert.equal(roles.roles['verifier'].model, 'custom-r');
  });

  it('--dry-run makes zero filesystem writes while reporting planned files', () => {
    const dest = makeTempDest();
    const res = runInstaller(['install', '--dest', dest, '--target', 'dual', '--dry-run', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.status, 'DRY_RUN');
    assert.ok(data.filesCount > 0);
    assert.deepEqual(fs.readdirSync(dest), []);
  });

  it('rejects invalid --target, --preset, --skills, or --engine with exit code 2', () => {
    const dest = makeTempDest();
    for (const bad of [
      ['install', '--dest', dest, '--target', 'invalid'],
      ['install', '--dest', dest, '--preset', 'invalid'],
      ['install', '--dest', dest, '--skills', 'invalid'],
      ['install', '--dest', dest, '--engine', 'invalid']
    ]) {
      const res = runInstaller(bad);
      assert.equal(res.status, 2, `Expected exit 2 for ${bad.join(' ')}`);
    }
  });
});
