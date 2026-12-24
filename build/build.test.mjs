import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as installer from './build.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INSTALL_CLI = path.join(__dirname, 'build.mjs');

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
      midTier: 'gpt-4.1',
      lowTier: 'gpt-4.1-mini',
      readOnly: 'gpt-4.1-mini'
    });
    assert.deepEqual(
      installer.resolveModelTiers(catalog, 'default', { lowTier: 'custom-fast' }),
      {
        highTier: 'inherit',
        midTier: 'sonnet',
        lowTier: 'custom-fast',
        readOnly: 'sonnet'
      }
    );
    assert.equal(installer.resolveModelTiers(catalog, 'default', { midTier: 'opus' }).midTier, 'opus');
    assert.equal(installer.resolveModelTiers(catalog, 'antigravity').midTier, 'inherit');
    assert.equal(installer.resolveModelTiers(catalog, 'antigravity-eco').midTier, 'pro');
    assert.throws(() => installer.resolveModelTiers(catalog, 'nonexistent-preset'));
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

  it('rewriteGateCommand rewrites canonical gate references while preserving flags', () => {
    const sample = [
      'Run `node skills/proofstack/scripts/gate.mjs verify --laws .proofstack/t.laws.json`.',
      'Or inspect `skills/proofstack/scripts/gate.mjs` directly.'
    ].join('\n');

    const claudeCmd = installer.rewriteGateCommand(sample, 'node .claude/skills/proofstack/scripts/gate.mjs');
    assert.match(claudeCmd, /`node \.claude\/skills\/proofstack\/scripts\/gate\.mjs verify --laws/);
    assert.match(claudeCmd, /`\.claude\/skills\/proofstack\/scripts\/gate\.mjs` directly/);
    assert.doesNotMatch(claudeCmd, /\.claude\/\.claude/);

    const openTs = installer.rewriteGateCommand(sample, 'node .agents/skills/proofstack/scripts/gate.ts');
    assert.match(openTs, /node \.agents\/skills\/proofstack\/scripts\/gate\.ts verify --laws/);
    assert.match(openTs, /`\.agents\/skills\/proofstack\/scripts\/gate\.ts` directly/);
    assert.doesNotMatch(openTs, /\.agents\/.*\.agents/);

    const rustCmd = installer.rewriteGateCommand(sample, 'proofstack-gate');
    assert.match(rustCmd, /`proofstack-gate verify --laws/);
    assert.match(rustCmd, /`proofstack-gate` directly/);

    // A longer path that ends the same way is another file, not the canonical reference.
    const repoPath = 'See `src/skills/proofstack/scripts/gate.mjs`.';
    assert.equal(installer.rewriteGateCommand(repoPath, 'node .claude/skills/proofstack/scripts/gate.mjs'), repoPath);
  });

  it('findBrokenScriptReferences accepts only paths that exist in the installed layout', () => {
    const base = {
      skillRootRel: '.claude/skills',
      gateCommand: 'node .claude/skills/proofstack/scripts/gate.mjs',
      selectedSkills: ['proofstack', 'telemetry'],
      skillFiles: new Set(['proofstack/scripts/gate.mjs', 'proofstack/scripts/gate.ts', 'telemetry/scripts/telemetry.mjs'])
    };
    const check = (/** @type {string} */ text, extra = {}) => installer.findBrokenScriptReferences(text, { ...base, ...extra });

    assert.deepEqual(check('`node .claude/skills/proofstack/scripts/gate.mjs verify` and .claude/skills/telemetry/scripts/telemetry.mjs.'), []);
    assert.deepEqual(check('skills/telemetry/scripts/telemetry.mjs'), ['skills/telemetry/scripts/telemetry.mjs'], 'not rewritten');
    assert.deepEqual(check('./.claude/skills/telemetry/scripts/telemetry.mjs'), ['./.claude/skills/telemetry/scripts/telemetry.mjs']);
    assert.deepEqual(check('src/skills/proofstack/scripts/gate.mjs'), ['src/skills/proofstack/scripts/gate.mjs'], 'repository path');
    assert.deepEqual(check('.claude/skills/telemetry/scripts/gone.mjs'), ['.claude/skills/telemetry/scripts/gone.mjs'], 'missing file');
    // The gate path must be the one of the chosen engine, even when the other file is there.
    assert.deepEqual(check('.claude/skills/proofstack/scripts/gate.ts'), ['.claude/skills/proofstack/scripts/gate.ts']);
    assert.deepEqual(check('.claude/skills/proofstack/scripts/gate.mjs', { gateCommand: 'proofstack-gate' }), ['.claude/skills/proofstack/scripts/gate.mjs']);
    // A skill that was not selected has no files here, but its paths still use the layout's root.
    assert.deepEqual(check('.claude/skills/orchestrator/scripts/ship.mjs'), []);
    assert.deepEqual(check('skills/orchestrator/scripts/ship.mjs'), ['skills/orchestrator/scripts/ship.mjs']);
    assert.deepEqual(check('my-app/skills/custom/scripts/run.mjs'), [], 'not one of our skills');
  });

  it('src/manifests plugin templates are valid with existing logo asset', () => {
    const repoRoot = path.resolve(__dirname, '..');
    const agyManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/manifests/antigravity.plugin.json'), 'utf8'));
    assert.equal(agyManifest.name, 'bibman-orchestrator');
    assert.ok(agyManifest.displayName);
    assert.ok(Array.isArray(agyManifest.suggestedPrompts) && agyManifest.suggestedPrompts.length >= 3);
    assert.ok(fs.existsSync(path.join(repoRoot, agyManifest.logo)), `Missing logo: ${agyManifest.logo}`);

    const claudeManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'src/manifests/claude.plugin.json'), 'utf8'));
    assert.equal(claudeManifest.name, 'bibman-orchestrator');
    assert.equal(claudeManifest.license, 'MIT');
  });

});

describe('Multi-Provider Installer — CLI Integration Tests', () => {
  it('list-presets --json returns all 9 built-in presets', () => {
    const res = runInstaller(['list-presets', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    for (const name of ['default', 'antigravity', 'antigravity-eco', 'gemini-cli', 'tiered-strict', 'openai', 'local-oss', 'open-weights', 'abstract']) {
      assert.ok(data.presets[name], `Missing preset ${name}`);
    }
    assert.equal(data.presets['antigravity-eco'].highTier, 'pro');
    assert.equal(data.presets['antigravity-eco'].lowTier, 'flash');
    assert.equal(data.presets['antigravity-eco'].readOnly, 'flash_lite');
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
    const claudeSkillMd = fs.readFileSync(path.join(dest, '.claude/skills/proofstack/SKILL.md'), 'utf8');
    assert.match(claudeSkillMd, /node \.claude\/skills\/proofstack\/scripts\/gate\.mjs verify/);
    assert.match(lawgiverMd, /node \.claude\/skills\/proofstack\/scripts\/gate\.mjs init-laws/);
    assert.match(lawgiverMd, /- Bash$/m);
    assert.match(fs.readFileSync(path.join(dest, '.claude/agents/formal-auditor.md'), 'utf8'), /^disallowedTools:/m);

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
    const openSkillMd = fs.readFileSync(path.join(dest, '.agents/skills/proofstack/SKILL.md'), 'utf8');
    assert.match(openSkillMd, /node \.agents\/skills\/proofstack\/scripts\/gate\.ts verify/);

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
    // Calibrated defaults (docs/budgets.md) travel into the installed roles file.
    assert.deepEqual(roles.coordinatorBudget, { maxSteps: 73, maxNewTokens: 570000, maxOverheadAboveBaselineTokens: 155000 });
    assert.deepEqual(roles.roles['security-auditor'].budget, { maxSteps: 7, maxNewTokens: 65000 });
    assert.deepEqual(roles.roles['worker-lite'].budget, { maxSteps: 5, maxNewTokens: 45000 });
    assert.deepEqual(roles.roles['implementer'].budget, { maxSteps: 24, maxNewTokens: 155000 });
    for (const role of Object.values(roles.roles)) {
      for (const key of Object.keys(role.budget || {})) {
        assert.ok(!['maxTotalTokens', 'maxAvgContextTokens'].includes(key), `deprecated budget key ${key}`);
      }
    }
    assert.equal(roles.roles['verifier'].model, 'custom-r');
  });

  it('install --target antigravity creates standalone drop-in plugin bundle without modifying .gitignore', () => {
    const dest = makeTempDest();
    const res = runInstaller(['install', '--dest', dest, '--target', 'antigravity', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.status, 'INSTALLED');
    assert.equal(data.preset, 'antigravity');
    assert.equal(data.gitignoreUpdated, false);
    assert.equal(fs.existsSync(path.join(dest, '.gitignore')), false);

    const manifest = JSON.parse(fs.readFileSync(path.join(dest, 'plugin.json'), 'utf8'));
    assert.equal(manifest.name, 'bibman-orchestrator');
    assert.equal(manifest.logo, 'assets/logo.png');
    assert.ok(fs.existsSync(path.join(dest, 'assets/logo.png')));
    assert.ok(fs.existsSync(path.join(dest, 'README.md')));
    assert.ok(fs.existsSync(path.join(dest, 'LICENSE')));
    assert.ok(fs.existsSync(path.join(dest, 'skills/orchestrator/SKILL.md')));
    assert.ok(fs.existsSync(path.join(dest, 'skills/proofstack/scripts/gate.mjs')));

    assert.match(fs.readFileSync(path.join(dest, 'agents/lawgiver.md'), 'utf8'), /^model: inherit$/m);
    assert.match(fs.readFileSync(path.join(dest, 'agents/worker-lite.md'), 'utf8'), /^model: flash$/m);
    assert.match(fs.readFileSync(path.join(dest, 'agents/verifier.md'), 'utf8'), /^model: flash_lite$/m);

    for (const writerRole of ['lawgiver', 'worker-lite', 'implementer']) {
      const md = fs.readFileSync(path.join(dest, `agents/${writerRole}.md`), 'utf8');
      assert.match(md, /  - read_file\r?\n  - write_file\r?\n  - edit_file\r?\n  - run_command/);
      assert.match(md, /^mainAgent: false$/m);
      assert.match(md, /^subagent: true$/m);
      assert.doesNotMatch(md, /^disallowedTools:|^maxTurns:|\s+-\s+(Read|Write|Edit|Glob|Grep|Bash)$/m);
    }

    for (const roRole of ['explorer', 'security-scout']) {
      const md = fs.readFileSync(path.join(dest, `agents/${roRole}.md`), 'utf8');
      assert.match(md, /tools:\r?\n  - read_file\r?\nmainAgent: false/);
      assert.doesNotMatch(md, /run_command|write_file|edit_file/);
    }

    for (const roRole of ['formal-auditor', 'reviewer', 'verifier', 'security-auditor']) {
      const md = fs.readFileSync(path.join(dest, `agents/${roRole}.md`), 'utf8');
      assert.match(md, /  - read_file\r?\n  - run_command/);
      assert.doesNotMatch(md, /write_file|edit_file/);
      assert.match(md, /^mainAgent: false$/m);
      assert.match(md, /^subagent: true$/m);
      assert.doesNotMatch(md, /^disallowedTools:|^maxTurns:|\s+-\s+(Read|Write|Edit|Glob|Grep|Bash)$/m);
    }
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

describe('Proofstack Laws — gemini-cli preset & validatePluginManifest', () => {
  it('LAW-01: gemini-cli preset exists in catalog and resolves tiers with optional overrides', () => {
    const catalog = installer.loadPresets();
    const preset = catalog.presets['gemini-cli'];
    assert.ok(preset, 'Missing gemini-cli preset');
    assert.equal(typeof preset.description, 'string');
    assert.ok(preset.description.trim().length > 0, 'gemini-cli description must be non-empty');
    assert.equal(preset.highTier, 'gemini-2.5-pro');
    assert.equal(preset.lowTier, 'gemini-2.5-flash');
    assert.equal(preset.readOnly, 'gemini-2.5-flash-lite');

    assert.deepEqual(installer.resolveModelTiers(catalog, 'gemini-cli'), {
      highTier: 'gemini-2.5-pro',
      midTier: 'gemini-2.5-pro',
      lowTier: 'gemini-2.5-flash',
      readOnly: 'gemini-2.5-flash-lite'
    });

    assert.deepEqual(installer.resolveModelTiers(catalog, 'gemini-cli', { lowTier: 'custom-flash' }), {
      highTier: 'gemini-2.5-pro',
      midTier: 'gemini-2.5-pro',
      lowTier: 'custom-flash',
      readOnly: 'gemini-2.5-flash-lite'
    });
  });

  it('LAW-02: CLI list-presets and open-skills install support gemini-cli preset', () => {
    const listRes = runInstaller(['list-presets', '--json']);
    assert.equal(listRes.status, 0, listRes.stderr);
    const listed = JSON.parse(listRes.stdout).presets['gemini-cli'];
    assert.ok(listed, 'list-presets --json must include gemini-cli');
    assert.equal(typeof listed.description, 'string');
    assert.ok(listed.description.trim().length > 0, 'listed gemini-cli description must be non-empty');
    assert.equal(listed.highTier, 'gemini-2.5-pro');
    assert.equal(listed.lowTier, 'gemini-2.5-flash');
    assert.equal(listed.readOnly, 'gemini-2.5-flash-lite');

    const dest = makeTempDest();
    const installRes = runInstaller([
      'install',
      '--dest',
      dest,
      '--target',
      'open-skills',
      '--preset',
      'gemini-cli',
      '--json'
    ]);
    assert.equal(installRes.status, 0, installRes.stderr);

    const roles = JSON.parse(fs.readFileSync(path.join(dest, '.agents/roles.json'), 'utf8'));
    assert.equal(roles.preset, 'gemini-cli');
    assert.equal(roles.roles.lawgiver.model, 'gemini-2.5-pro');
    assert.equal(roles.roles['worker-lite'].model, 'gemini-2.5-flash');
    assert.equal(roles.roles.explorer.model, 'gemini-2.5-flash-lite');
  });

  it('LAW-03: validatePluginManifest accepts repo manifests, minimal manifest, and full SemVer manifest', () => {
    assert.equal(typeof installer.validatePluginManifest, 'function');

    const rootManifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', 'src', 'manifests', 'antigravity.plugin.json'), 'utf8')
    );
    const claudeManifest = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '..', 'src', 'manifests', 'claude.plugin.json'), 'utf8')
    );
    const minimalManifest = {
      name: 'my-plugin',
      description: 'Minimal plugin',
      version: '1.0.0'
    };
    const fullManifest = {
      name: 'my-plugin-2',
      description: 'Full plugin',
      version: '1.2.3-beta.1+build.42',
      displayName: 'My Plugin',
      logo: 'assets/icon.png',
      license: 'Apache-2.0',
      author: { name: 'Core Team', url: 'https://example.org' },
      homepage: 'https://example.org',
      repository: 'https://example.org/repo',
      suggestedPrompts: ['Run check']
    };

    for (const manifest of [rootManifest, claudeManifest, minimalManifest, fullManifest]) {
      assert.deepEqual(installer.validatePluginManifest(manifest), { valid: true, errors: [] });
    }
  });

  it('LAW-04: validatePluginManifest rejects non-objects and accumulates missing required fields without throwing', () => {
    for (const input of [null, undefined, 'text', 42, true, []]) {
      const res = installer.validatePluginManifest(input);
      assert.equal(res.valid, false);
      assert.ok(Array.isArray(res.errors));
      assert.ok(res.errors.length >= 1);
      for (const err of res.errors) {
        assert.equal(typeof err, 'string');
        assert.ok(err.trim().length > 0);
      }
    }

    const emptyRes = installer.validatePluginManifest({});
    assert.equal(emptyRes.valid, false);
    assert.ok(Array.isArray(emptyRes.errors));
    assert.ok(emptyRes.errors.length >= 3, `Expected >= 3 accumulated errors, got ${emptyRes.errors.length}`);
    for (const err of emptyRes.errors) {
      assert.equal(typeof err, 'string');
      assert.ok(err.trim().length > 0);
    }
    assert.ok(emptyRes.errors.some((e) => /\bname\b/i.test(e)), 'Expected error referencing name');
    assert.ok(emptyRes.errors.some((e) => /\bdescription\b/i.test(e)), 'Expected error referencing description');
    assert.ok(emptyRes.errors.some((e) => /\bversion\b/i.test(e)), 'Expected error referencing version');
  });

  it('LAW-05: validatePluginManifest enforces field format and path/URL security invariants', () => {
    const base = {
      name: 'valid-plugin',
      description: 'Valid plugin',
      version: '1.0.0'
    };

    const invalidCases = [
      ...['', '   ', 'UpperCase', 'has space', '-leading', 'trailing-', 'bad--double', '../escape', 123].map(
        (name) => ({ ...base, name })
      ),
      ...['', '   ', 42].map((description) => ({ ...base, description })),
      ...['', '1.0', 'v1.0.0', '01.0.0', 'abc', 100].map((version) => ({ ...base, version })),
      ...[
        '',
        '/abs/logo.png',
        '../secret.png',
        'assets/../secret.png',
        'assets\\logo.png',
        'C:/logo.png',
        ' assets/logo.png ',
        42
      ].map((logo) => ({ ...base, logo })),
      ...[
        null,
        'alice',
        [],
        {},
        { name: '   ' },
        { name: 'Team', url: 'ftp://example.org' },
        { name: 'Team', url: 'not-a-url' },
        { name: 'Team', url: '' }
      ].map((author) => ({ ...base, author })),
      ...['prompt', [], ['ok', ''], ['ok', '   '], [123]].map((suggestedPrompts) => ({
        ...base,
        suggestedPrompts
      })),
      { ...base, displayName: '' },
      { ...base, license: '   ' },
      { ...base, homepage: 'not-a-url' },
      { ...base, repository: 'javascript:alert(1)' }
    ];

    for (const candidate of invalidCases) {
      const res = installer.validatePluginManifest(candidate);
      assert.equal(res.valid, false, `Expected invalid for ${JSON.stringify(candidate)}`);
      assert.ok(Array.isArray(res.errors) && res.errors.length >= 1);
    }
  });

  it('LAW-06: validatePluginManifest is pure, handles deeply frozen inputs, and is deterministic', () => {
    function deepFreeze(value) {
      if (value && typeof value === 'object') {
        Object.freeze(value);
        for (const prop of Object.values(value)) {
          deepFreeze(prop);
        }
      }
      return value;
    }

    const frozenValid = deepFreeze({
      name: 'frozen-plugin',
      description: 'Immutable valid manifest',
      version: '1.0.0',
      author: { name: 'Core Team', url: 'https://example.org' },
      suggestedPrompts: ['Verify laws']
    });

    const res1 = installer.validatePluginManifest(frozenValid);
    const res2 = installer.validatePluginManifest(frozenValid);
    assert.deepEqual(res1, { valid: true, errors: [] });
    assert.deepEqual(res1, res2);

    const invalidInput = { name: 'Bad Name', description: '', version: 'bad' };
    const bad1 = installer.validatePluginManifest(invalidInput);
    const bad2 = installer.validatePluginManifest(invalidInput);
    assert.equal(bad1.valid, false);
    assert.deepEqual(bad1, bad2);
  });

  it('LAW-07: installer antigravity bundle produces a valid plugin.json manifest', () => {
    const dest = makeTempDest();
    const res = runInstaller(['install', '--dest', dest, '--target', 'antigravity', '--json']);
    assert.equal(res.status, 0, res.stderr);

    const bundleManifest = JSON.parse(fs.readFileSync(path.join(dest, 'plugin.json'), 'utf8'));
    assert.deepEqual(installer.validatePluginManifest(bundleManifest), { valid: true, errors: [] });
  });
});

describe('Telemetry Skill Packaging & Script Path Rewriting', () => {
  it('rewriteSkillScriptPaths rewrites canonical skill script paths for claude, open-skills, and antigravity targets', () => {
    const sample = [
      'Run `node skills/telemetry/scripts/telemetry.mjs report --json`.',
      'Inspect `skills/telemetry/scripts/telemetry.mjs` for CLI flags.'
    ].join('\n');

    const claudeMd = installer.rewriteSkillScriptPaths(sample, '.claude/skills');
    assert.match(claudeMd, /`node \.claude\/skills\/telemetry\/scripts\/telemetry\.mjs report --json`/);
    assert.match(claudeMd, /`\.claude\/skills\/telemetry\/scripts\/telemetry\.mjs` for CLI flags/);
    assert.doesNotMatch(claudeMd, /\.claude\/\.claude/);

    const openMd = installer.rewriteSkillScriptPaths(sample, '.agents/skills');
    assert.match(openMd, /`node \.agents\/skills\/telemetry\/scripts\/telemetry\.mjs report --json`/);
    assert.match(openMd, /`\.agents\/skills\/telemetry\/scripts\/telemetry\.mjs` for CLI flags/);

    const agyMd = installer.rewriteSkillScriptPaths(sample, 'skills');
    assert.equal(agyMd, sample);
  });

  it('install supports --skills telemetry and comma-separated --skills proofstack,telemetry without touching .gitignore when proofstack is excluded', () => {
    const destTelemetryOnly = makeTempDest();
    const resOnly = runInstaller([
      'install',
      '--dest',
      destTelemetryOnly,
      '--target',
      'claude',
      '--skills',
      'telemetry',
      '--json'
    ]);
    assert.equal(resOnly.status, 0, resOnly.stderr);
    const dataOnly = JSON.parse(resOnly.stdout);
    assert.deepEqual(dataOnly.skills, ['telemetry']);
    assert.equal(dataOnly.gitignoreUpdated, false);
    assert.ok(fs.existsSync(path.join(destTelemetryOnly, '.claude/skills/telemetry/SKILL.md')));
    assert.ok(fs.existsSync(path.join(destTelemetryOnly, '.claude/skills/telemetry/scripts/telemetry.mjs')));
    assert.equal(fs.existsSync(path.join(destTelemetryOnly, '.claude/skills/proofstack')), false);

    const rewrittenSkill = fs.readFileSync(path.join(destTelemetryOnly, '.claude/skills/telemetry/SKILL.md'), 'utf8');
    assert.match(rewrittenSkill, /node \.claude\/skills\/telemetry\/scripts\/telemetry\.mjs/);

    const destCombo = makeTempDest();
    const resCombo = runInstaller([
      'install',
      '--dest',
      destCombo,
      '--target',
      'open-skills',
      '--skills',
      'proofstack,telemetry',
      '--preset',
      'openai',
      '--json'
    ]);
    assert.equal(resCombo.status, 0, resCombo.stderr);
    const dataCombo = JSON.parse(resCombo.stdout);
    assert.deepEqual(dataCombo.skills, ['proofstack', 'telemetry']);
    assert.ok(fs.existsSync(path.join(destCombo, '.agents/skills/telemetry/scripts/telemetry.mjs')));

    const installedTelemetry = spawnSync(
      process.execPath,
      [path.join(destCombo, '.agents/skills/telemetry/scripts/telemetry.mjs'), 'models', '--workspace', destCombo, '--json'],
      { encoding: 'utf8' }
    );
    assert.equal(installedTelemetry.status, 0, installedTelemetry.stderr);
    const installedModels = JSON.parse(installedTelemetry.stdout);
    assert.equal(installedModels.declared.preset, 'openai');
    assert.equal(installedModels.declared.coordinatorHighTier.declaredModel, 'gpt-4.1');
  });

  it('install --skills security-audit packages security-scout (readOnly) and security-auditor (highTier) and rewrites audit-scan.mjs paths', () => {
    const destClaude = makeTempDest();
    const resClaude = runInstaller([
      'install',
      '--dest',
      destClaude,
      '--target',
      'claude',
      '--skills',
      'security-audit',
      '--preset',
      'tiered-strict',
      '--json'
    ]);
    assert.equal(resClaude.status, 0, resClaude.stderr);
    const dataClaude = JSON.parse(resClaude.stdout);
    assert.deepEqual(dataClaude.skills, ['security-audit']);
    assert.equal(dataClaude.gitignoreUpdated, false);

    const scoutMd = fs.readFileSync(path.join(destClaude, '.claude/agents/security-scout.md'), 'utf8');
    const auditorMd = fs.readFileSync(path.join(destClaude, '.claude/agents/security-auditor.md'), 'utf8');
    assert.match(scoutMd, /^model: sonnet$/m);
    assert.match(auditorMd, /^model: opus$/m);
    assert.match(scoutMd, /^disallowedTools:/m);
    assert.match(auditorMd, /^disallowedTools:/m);

    const skillMd = fs.readFileSync(path.join(destClaude, '.claude/skills/security-audit/SKILL.md'), 'utf8');
    assert.match(skillMd, /node \.claude\/skills\/security-audit\/scripts\/audit-scan\.mjs preflight/);
    assert.match(skillMd, /node \.claude\/skills\/security-audit\/scripts\/audit-scan\.mjs bundle/);
    assert.ok(fs.existsSync(path.join(destClaude, '.claude/skills/security-audit/scripts/audit-scan.mjs')));
    assert.equal(fs.existsSync(path.join(destClaude, '.claude/agents/worker-lite.md')), false);
  });

  it('SEC-03: rejects Object.prototype preset keys (toString, constructor, __proto__) cleanly with exit 2', () => {
    const catalog = installer.loadPresets();
    for (const badPreset of ['toString', 'constructor', '__proto__']) {
      assert.throws(() => installer.resolveModelTiers(catalog, badPreset), /Unknown preset/);

      const dest = makeTempDest();
      const res = runInstaller(['install', '--dest', dest, '--target', 'open-skills', '--preset', badPreset]);
      assert.equal(res.status, 2, `Expected exit 2 for preset ${badPreset}`);
      assert.match(res.stderr, /Unknown preset/);
      assert.equal(fs.existsSync(path.join(dest, '.agents')), false);
    }
  });
});

describe('Neutral source → harness bundles (ADR 001, increment 1)', () => {
  /** Expected Claude Code frontmatter per role with the default preset (identical to the hand-written agents it replaces). */
  const OWNED = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'];
  const RO = ['Read', 'Grep', 'Glob'];
  const RO_EXEC = ['Read', 'Grep', 'Glob', 'Bash'];
  const NO_WRITE = ['Write', 'Edit', 'NotebookEdit'];
  // maxTurns is twice the role's budget maxSteps, never under 20 (ADR 005, D2); omitClaudeMd only on read-only roles (E2).
  /** @type {Record<string, { model: string, tools: string[], disallowed: string[], maxTurns: string, omit?: boolean }>} */
  const EXPECTED_CLAUDE = {
    explorer: { model: 'sonnet', tools: RO, disallowed: [...NO_WRITE, 'Bash'], maxTurns: '20', omit: true },
    'security-scout': { model: 'sonnet', tools: RO, disallowed: [...NO_WRITE, 'Bash'], maxTurns: '20', omit: true },
    reviewer: { model: 'sonnet', tools: RO_EXEC, disallowed: NO_WRITE, maxTurns: '54' },
    verifier: { model: 'sonnet', tools: RO_EXEC, disallowed: NO_WRITE, maxTurns: '58', omit: true },
    'formal-auditor': { model: 'inherit', tools: RO_EXEC, disallowed: NO_WRITE, maxTurns: '20' },
    'security-auditor': { model: 'inherit', tools: RO_EXEC, disallowed: NO_WRITE, maxTurns: '20' },
    implementer: { model: 'sonnet', tools: OWNED, disallowed: [], maxTurns: '48' },
    lawgiver: { model: 'inherit', tools: OWNED, disallowed: [], maxTurns: '36' },
    'worker-lite': { model: 'haiku', tools: OWNED, disallowed: [], maxTurns: '20' }
  };
  const CLAUDE_TOOL_NAMES = /^\s+-\s+(Read|Write|Edit|Glob|Grep|Bash|NotebookEdit)\s*$/m;
  const AGY_TOOL_NAMES = /^\s+-\s+(read_file|write_file|edit_file|run_command)\s*$/m;

  /** @param {string} md */
  function parseFrontmatter(md) {
    const lines = md.split(/\r?\n/);
    const end = lines.indexOf('---', 1);
    /** @type {Record<string, string | string[]>} */
    const out = {};
    let listKey = '';
    for (const line of lines.slice(1, end)) {
      const item = /^\s+-\s+(.+)$/.exec(line);
      if (item && listKey) {
        /** @type {string[]} */ (out[listKey]).push(item[1].trim());
        continue;
      }
      const idx = line.indexOf(':');
      const key = line.slice(0, idx);
      const value = line.slice(idx + 1).trim();
      listKey = value ? '' : key;
      out[key] = value || [];
    }
    return out;
  }

  it('bundle --target claude renders each agent: model, tools, disallowedTools, maxTurns from the budget, omitClaudeMd', () => {
    const out = path.join(makeTempDest(), 'claude');
    const res = runInstaller(['bundle', '--target', 'claude', '--out', out, '--json']);
    assert.equal(res.status, 0, res.stderr);
    for (const [role, exp] of Object.entries(EXPECTED_CLAUDE)) {
      const fm = parseFrontmatter(fs.readFileSync(path.join(out, 'agents', `${role}.md`), 'utf8'));
      assert.equal(fm.name, role);
      assert.equal(fm.model, exp.model, `${role} model`);
      assert.deepEqual(fm.tools, exp.tools, `${role} tools`);
      assert.deepEqual(fm.disallowedTools || [], exp.disallowed, `${role} disallowedTools`);
      assert.equal(fm.maxTurns, exp.maxTurns, `${role} maxTurns`);
      assert.equal(fm.omitClaudeMd, exp.omit ? 'true' : undefined, `${role} omitClaudeMd`);
      assert.equal(fm.access, undefined);
      assert.equal(fm.tier, undefined);
    }
  });

  it('each bundle carries only its own harness manifest and tool names', () => {
    const root = makeTempDest();
    for (const target of ['claude', 'antigravity', 'agents']) {
      const res = runInstaller(['bundle', '--target', target, '--out', path.join(root, target), '--json']);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).target, target);
    }
    const claude = path.join(root, 'claude');
    assert.ok(fs.existsSync(path.join(claude, '.claude-plugin', 'plugin.json')));
    assert.equal(fs.existsSync(path.join(claude, 'plugin.json')), false);
    for (const f of fs.readdirSync(path.join(claude, 'agents'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(claude, 'agents', f), 'utf8'), AGY_TOOL_NAMES, f);
    }

    const agy = path.join(root, 'antigravity');
    assert.ok(fs.existsSync(path.join(agy, 'plugin.json')));
    assert.equal(fs.existsSync(path.join(agy, '.claude-plugin')), false);
    for (const f of fs.readdirSync(path.join(agy, 'agents'))) {
      const md = fs.readFileSync(path.join(agy, 'agents', f), 'utf8');
      assert.doesNotMatch(md, CLAUDE_TOOL_NAMES, f);
      assert.doesNotMatch(md, /^(maxTurns|disallowedTools|access|tier):/m, f);
    }

    const agents = path.join(root, 'agents');
    const roles = JSON.parse(fs.readFileSync(path.join(agents, '.agents', 'roles.json'), 'utf8'));
    assert.equal(roles.roles.reviewer.model, 'sonnet');
    assert.equal(roles.roles.reviewer.access, 'read-only-exec');
    assert.ok(fs.existsSync(path.join(agents, '.agents', 'skills', 'orchestrator', 'SKILL.md')));
    assert.equal(fs.existsSync(path.join(agents, 'plugin.json')), false);
    assert.equal(fs.existsSync(path.join(agents, '.claude-plugin')), false);
  });

  it('refuses --engine rust in every bundle layout, keeps the previous output, and says where the binary comes from in an install', () => {
    const distRoot = path.resolve(__dirname, '..', 'dist');
    fs.mkdirSync(distRoot, { recursive: true });
    const out = fs.mkdtempSync(path.join(distRoot, 'test-rust-'));
    tempDirs.push(out);
    fs.writeFileSync(path.join(out, 'previous.txt'), 'keep me');
    for (const target of ['claude', 'antigravity', 'agents']) {
      const res = runInstaller(['bundle', '--target', target, '--out', out, '--engine', 'rust']);
      assert.equal(res.status, 2, target);
      assert.match(res.stderr, /CONFIG_ERROR: --engine rust is not available for bundles/);
    }
    assert.deepEqual(fs.readdirSync(out), ['previous.txt']);
    assert.equal(runInstaller(['bundle', '--target', 'claude', '--out', out]).status, 0);
    assert.equal(fs.existsSync(path.join(out, 'previous.txt')), false, 'a valid build replaces the folder');

    const dest = makeTempDest();
    assert.equal(runInstaller(['install', '--dest', dest, '--target', 'antigravity', '--engine', 'rust']).status, 2);
    assert.deepEqual(fs.readdirSync(dest), []);
    const project = runInstaller(['install', '--dest', dest, '--target', 'claude', '--engine', 'rust', '--json']);
    assert.equal(project.status, 0, project.stderr);
    assert.match(project.stderr, /NOTE: --engine rust runs proofstack-gate from the PATH/);
    assert.equal(JSON.parse(project.stdout).engine, 'rust');
  });

  it('the doctor recognizes every tool name the build can write', async () => {
    const { validateBundleEntries } = await import('../src/doctor/doctor.mjs');
    const foreign = (/** @type {string} */ harness, /** @type {string} */ tool) =>
      validateBundleEntries(harness, () => true, [{ file: 'x.md', content: `---\nname: x\nmodel: inherit\ntools:\n  - ${tool}\n---\n` }])
        .errors.some((/** @type {string} */ e) => e.includes(tool));
    for (const { claude, antigravity } of Object.values(installer.TOOLS_BY_ACCESS)) {
      for (const tool of [...claude.tools, ...claude.disallowedTools]) assert.ok(foreign('antigravity', tool), tool);
      for (const tool of antigravity.tools) assert.ok(foreign('claude', tool), tool);
    }
  });

  it('bundle refuses a non-empty output folder outside dist/ and an unknown target', () => {
    const out = makeTempDest();
    fs.writeFileSync(path.join(out, 'keep.txt'), 'user data');
    const res = runInstaller(['bundle', '--target', 'claude', '--out', out]);
    assert.equal(res.status, 2);
    assert.match(res.stderr, /not empty and is outside dist/);
    assert.equal(fs.readFileSync(path.join(out, 'keep.txt'), 'utf8'), 'user data');

    assert.equal(runInstaller(['bundle', '--target', 'open-skills']).status, 2);
    assert.equal(runInstaller(['bundle']).status, 2);
  });

  it('every src/roles/*.md is neutral and matches src/roles.json', () => {
    const catalog = installer.loadPresets();
    const rolesDir = path.resolve(__dirname, '..', 'src', 'roles');
    const files = fs.readdirSync(rolesDir).filter((f) => f.endsWith('.md'));
    assert.deepEqual(files.map((f) => f.slice(0, -3)).sort(), Object.keys(catalog.roles).sort());
    for (const f of files) {
      const raw = fs.readFileSync(path.join(rolesDir, f), 'utf8');
      assert.doesNotMatch(raw.split(/^---$/m)[1], /^(tools|disallowedTools|model):/m, f);
      const spec = catalog.roles[f.slice(0, -3)];
      assert.doesNotThrow(() =>
        installer.renderRoleAgent(raw, { harness: 'claude', model: 'x', expected: { access: spec.access, tier: spec.tier } })
      );
    }
  });

  it('renderRoleAgent fails closed on harness keys, catalog drift, and unknown values', () => {
    const neutral = ['---', 'name: r', 'description: d', 'access: read-only', 'tier: readOnly', '---', 'Body'].join('\n');
    const agy = installer.renderRoleAgent(neutral, { harness: 'antigravity', model: 'flash_lite' });
    assert.match(agy, /tools:\n  - read_file\nmainAgent: false\nsubagent: true\n---\nBody$/);

    const withTools = neutral.replace('tier: readOnly', 'tier: readOnly\ntools:\n  - Read');
    assert.throws(() => installer.renderRoleAgent(withTools, { harness: 'claude', model: 'x' }));
    const withModel = neutral.replace('tier: readOnly', 'tier: readOnly\nmodel: opus');
    assert.throws(() => installer.renderRoleAgent(withModel, { harness: 'claude', model: 'x' }), /must not declare "model"/);
    assert.throws(
      () => installer.renderRoleAgent(neutral, { harness: 'claude', model: 'x', expected: { access: 'read-only-exec', tier: 'readOnly' } }),
      /does not match the role catalog/
    );
    assert.throws(() => installer.renderRoleAgent(neutral.replace('read-only', 'root'), { harness: 'claude', model: 'x' }));
    assert.throws(() => installer.renderRoleAgent(neutral, { harness: /** @type {any} */ ('codex'), model: 'x' }));
    assert.throws(() => installer.renderRoleAgent(neutral, { harness: 'claude', model: ' ' }));
  });
});

describe('Bundle guards — harness marker, build validation, doctor (ADR 001, increment 2)', () => {
  /** @param {string} root @param {string} target */
  function bundleInto(root, target) {
    const out = path.join(root, target);
    const res = runInstaller(['bundle', '--target', target, '--out', out, '--json']);
    assert.equal(res.status, 0, res.stderr);
    return target === 'agents' ? path.join(out, '.agents') : out;
  }
  /**
   * @param {string} bundleRoot
   * @param {string[]} args
   * @param {Record<string, string>} [extraEnv]
   */
  function runDoctor(bundleRoot, args, extraEnv = {}) {
    const env = { ...process.env, ...extraEnv };
    delete env.CLAUDECODE;
    Object.assign(env, extraEnv);
    // A temporary project folder, so the resolved role table never lands in this repository.
    const res = spawnSync(process.execPath, [path.join(bundleRoot, 'scripts', 'doctor.mjs'), ...args], {
      encoding: 'utf8',
      env,
      cwd: makeTempDest()
    });
    return { status: res.status ?? -1, stdout: res.stdout || '', stderr: res.stderr || '' };
  }

  it('every bundle carries a harness marker and its doctor', () => {
    const root = makeTempDest();
    for (const target of ['claude', 'antigravity', 'agents']) {
      const bundleRoot = bundleInto(root, target);
      const marker = JSON.parse(fs.readFileSync(path.join(bundleRoot, 'bibman-bundle.json'), 'utf8'));
      assert.equal(marker.harness, target);
      assert.equal(marker.name, 'bibman-orchestrator');
      assert.ok(fs.existsSync(path.join(bundleRoot, 'scripts', 'doctor.mjs')));
      assert.equal(marker.notes.some((n) => /maxTurns/.test(n)), target === 'antigravity');
    }
  });

  it('the Claude bundle is its own marketplace, pinned to the plugin version', () => {
    const bundleRoot = bundleInto(makeTempDest(), 'claude');
    const plugin = JSON.parse(fs.readFileSync(path.join(bundleRoot, '.claude-plugin', 'plugin.json'), 'utf8'));
    const market = JSON.parse(fs.readFileSync(path.join(bundleRoot, '.claude-plugin', 'marketplace.json'), 'utf8'));
    assert.equal(market.plugins.length, 1);
    assert.equal(market.plugins[0].name, plugin.name);
    assert.equal(market.plugins[0].version, plugin.version);
    assert.equal(market.plugins[0].source, './');
  });

  it('each bundle carries the harness notes of its own harness; the .agents bundle keeps the neutral notes', () => {
    const root = makeTempDest();
    const notes = (/** @type {string} */ bundle) =>
      fs.readFileSync(path.join(bundle, 'skills', 'orchestrator', 'references', 'harness-notes.md'), 'utf8');
    assert.match(notes(bundleInto(root, 'claude')), /^# Harness Notes: Claude Code/);
    const agy = bundleInto(root, 'antigravity');
    assert.match(notes(agy), /^# Harness Notes: Antigravity/);
    for (const skill of ['proofstack', 'security-audit']) {
      assert.match(fs.readFileSync(path.join(agy, 'skills', skill, 'references', 'harness-notes.md'), 'utf8'), /^# Harness Notes: Antigravity/);
    }
    assert.match(notes(bundleInto(root, 'agents')), /^# Harness Notes\n/);
    // The dry run plans the same file and still validates.
    const dry = runInstaller(['bundle', '--target', 'antigravity', '--out', path.join(makeTempDest(), 'x'), '--dry-run', '--json']);
    assert.equal(dry.status, 0, dry.stderr);
  });

  it('Claude and Antigravity bundles carry their orchestration guard hook; agents bundle does not (ADR 003, ADR 005)', () => {
    const root = makeTempDest();
    const claude = bundleInto(root, 'claude');
    const hooks = JSON.parse(fs.readFileSync(path.join(claude, 'hooks', 'hooks.json'), 'utf8'));
    const entry = hooks.hooks.PreToolUse[0];
    assert.equal(entry.matcher, 'Agent|Task|Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell');
    assert.equal(entry.hooks[0].command, 'node "${CLAUDE_PLUGIN_ROOT}/scripts/bibman-hook.mjs"');
    assert.ok(fs.existsSync(path.join(claude, 'scripts', 'bibman-hook.mjs')));
    for (const name of ['guard-core.mjs', 'guard-state.mjs']) assert.ok(fs.existsSync(path.join(claude, 'scripts', name)), name);
    assert.equal(fs.existsSync(path.join(claude, 'hooks.json')), false);

    const agy = bundleInto(root, 'antigravity');
    const agyHooks = JSON.parse(fs.readFileSync(path.join(agy, 'hooks.json'), 'utf8'));
    const agyEntry = agyHooks['bibman-guard'].PreToolUse[0];
    assert.equal(agyEntry.matcher, 'invoke_subagent|edit_file|write_file|run_command');
    assert.equal(agyEntry.hooks[0].command, 'node ./scripts/bibman-hook.mjs');
    assert.equal(fs.existsSync(path.join(agy, 'hooks')), false);
    assert.ok(fs.existsSync(path.join(agy, 'scripts', 'bibman-hook.mjs')));
    for (const name of ['guard-core.mjs', 'guard-state.mjs']) assert.ok(fs.existsSync(path.join(agy, 'scripts', name)), name);

    const agents = bundleInto(root, 'agents');
    assert.equal(fs.existsSync(path.join(agents, 'hooks.json')), false);
    assert.equal(fs.existsSync(path.join(agents, 'scripts', 'bibman-hook.mjs')), false);

    // The doctor reports a Claude or Antigravity bundle without its hook, and ends a run without checking anything.
    fs.rmSync(path.join(claude, 'hooks'), { recursive: true });
    const broken = runDoctor(claude, ['--json'], { CLAUDECODE: '1' });
    assert.equal(broken.status, 1);
    assert.match(broken.stdout, /Missing hooks\/hooks\.json/);

    fs.rmSync(path.join(agy, 'hooks.json'));
    const brokenAgy = runDoctor(agy, ['--harness', 'antigravity', '--json']);
    assert.equal(brokenAgy.status, 1);
    assert.match(brokenAgy.stdout, /Missing hooks\.json/);

    const ended = runDoctor(claude, ['--end-run', '--json']);
    assert.equal(ended.status, 0);
    assert.equal(JSON.parse(ended.stdout).status, 'RUN_ENDED');
  });

  it('doctor --roles checks that the roles a run uses are installed with a model (ADR 003 preflight)', () => {
    const root = makeTempDest();
    const claude = bundleInto(root, 'claude');
    const ok = runDoctor(claude, ['--roles', 'explorer,implementer,reviewer', '--json'], { CLAUDECODE: '1' });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout).rolesChecked, ['explorer', 'implementer', 'reviewer']);

    const missing = runDoctor(claude, ['--roles', 'implementer,integrator', '--json'], { CLAUDECODE: '1' });
    assert.equal(missing.status, 1);
    assert.equal(JSON.parse(missing.stdout).status, 'INVALID_BUNDLE');
    assert.match(missing.stdout, /Role \\"integrator\\" is not installed/);

    const implPath = path.join(claude, 'agents', 'implementer.md');
    fs.writeFileSync(implPath, fs.readFileSync(implPath, 'utf8').replace(/^model: .*\n/m, ''));
    const noModel = runDoctor(claude, ['--roles', 'implementer'], { CLAUDECODE: '1' });
    assert.equal(noModel.status, 1);
    assert.match(noModel.stdout, /agents\/implementer\.md: declares no model\./);

    const agents = bundleInto(root, 'agents');
    const agentsRes = runDoctor(agents, ['--roles', 'implementer,nope', '--json']);
    assert.equal(agentsRes.status, 1);
    assert.match(agentsRes.stdout, /Role \\"nope\\" is not declared in roles\.json\./);
    assert.ok(!/implementer\\" is not declared/.test(agentsRes.stdout));

    const bad = runDoctor(claude, ['--roles']);
    assert.equal(bad.status, 2);
  });

  it('doctor reports OK on the right harness and HARNESS_MISMATCH (exit 1) on the wrong one', () => {
    const root = makeTempDest();
    const claude = bundleInto(root, 'claude');
    const agy = bundleInto(root, 'antigravity');

    const ok = runDoctor(claude, ['--json'], { CLAUDECODE: '1' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(JSON.parse(ok.stdout).status, 'OK');
    assert.equal(JSON.parse(ok.stdout).detectedFrom, 'env CLAUDECODE=1');

    const mismatch = runDoctor(agy, [], { CLAUDECODE: '1' });
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stdout, /HARNESS_MISMATCH/);
    assert.match(mismatch.stdout, /install the claude bundle/);

    const undetected = runDoctor(agy, ['--json']);
    assert.equal(undetected.status, 0);
    assert.equal(JSON.parse(undetected.stdout).status, 'OK_HARNESS_NOT_DETECTED');

    const flagged = runDoctor(claude, ['--harness', 'antigravity']);
    assert.equal(flagged.status, 1);
    assert.equal(runDoctor(claude, ['--harness', 'codex']).status, 2);
  });

  it('doctor flags a bundle whose agents carry another harness tool names', () => {
    const claude = bundleInto(makeTempDest(), 'claude');
    const agentPath = path.join(claude, 'agents', 'implementer.md');
    fs.writeFileSync(agentPath, fs.readFileSync(agentPath, 'utf8').replace('  - Read\n', '  - read_file\n'));
    const res = runDoctor(claude, ['--json'], { CLAUDECODE: '1' });
    assert.equal(res.status, 1);
    const out = JSON.parse(res.stdout);
    assert.equal(out.status, 'INVALID_BUNDLE');
    assert.ok(out.errors.some((e) => /implementer\.md: tool "read_file" belongs to another harness/.test(e)));
  });

  it('validateBundle catches foreign manifests and keys', async () => {
    const { validateBundle } = await import('../src/doctor/doctor.mjs');
    const root = makeTempDest();
    const claude = bundleInto(root, 'claude');
    fs.writeFileSync(path.join(claude, 'plugin.json'), '{}');
    assert.ok(validateBundle(claude, 'claude').errors.some((e) => /Foreign manifest plugin\.json/.test(e)));

    const agy = bundleInto(root, 'antigravity');
    const scout = path.join(agy, 'agents', 'security-scout.md');
    fs.writeFileSync(scout, fs.readFileSync(scout, 'utf8').replace('subagent: true', 'subagent: true\nmaxTurns: 12'));
    assert.ok(validateBundle(agy, 'antigravity').errors.some((e) => /key "maxTurns"/.test(e)));
    assert.deepEqual(validateBundle(bundleInto(root, 'agents'), 'agents').errors, []);
    assert.ok(validateBundle(root, 'codex').errors.length > 0);
  });

  it('bundle --dry-run succeeds for every target and writes nothing', () => {
    const root = makeTempDest();
    for (const target of ['claude', 'antigravity', 'agents']) {
      const out = path.join(root, target);
      const res = runInstaller(['bundle', '--target', target, '--out', out, '--dry-run', '--json']);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).status, 'DRY_RUN');
      assert.ok(!fs.existsSync(out) || fs.readdirSync(out).length === 0, target);
    }
  });

  it('planned-bundle validation reports the same errors as validateBundle on disk', async () => {
    const { validateBundle } = await import('../src/doctor/doctor.mjs');
    const root = makeTempDest();
    /** List a bundle as a dry run would: its files, plus the rendered agent files. */
    const plannedOf = (bundleRoot) => {
      const planned = [];
      const contents = new Map();
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, e.name);
          if (e.isDirectory()) walk(p);
          else {
            planned.push(p);
            if (path.dirname(p) === path.join(bundleRoot, 'agents')) contents.set(p, fs.readFileSync(p, 'utf8'));
          }
        }
      };
      walk(bundleRoot);
      return { planned, contents };
    };
    const compare = (bundleRoot, harness) => {
      const disk = validateBundle(bundleRoot, harness);
      const { planned, contents } = plannedOf(bundleRoot);
      assert.deepEqual(installer.validatePlannedBundle(bundleRoot, harness, planned, contents), disk, harness);
      return disk;
    };

    const claude = bundleInto(root, 'claude');
    fs.writeFileSync(path.join(claude, 'plugin.json'), '{}');
    const impl = path.join(claude, 'agents', 'implementer.md');
    fs.writeFileSync(impl, fs.readFileSync(impl, 'utf8').replace(/^(\s*-\s*)Read\b/m, '$1read_file'));
    const claudeErrors = compare(claude, 'claude').errors;
    assert.ok(claudeErrors.length >= 2, claudeErrors.join(' | '));
    assert.ok(claudeErrors.some((e) => /Foreign manifest plugin\.json/.test(e)));

    const agy = bundleInto(root, 'antigravity');
    fs.mkdirSync(path.join(agy, '.claude-plugin'));
    fs.writeFileSync(path.join(agy, '.claude-plugin', 'plugin.json'), '{}');
    const scout = path.join(agy, 'agents', 'security-scout.md');
    fs.writeFileSync(scout, fs.readFileSync(scout, 'utf8').replace('subagent: true', 'subagent: true\nmaxTurns: 12'));
    const agyErrors = compare(agy, 'antigravity').errors;
    assert.ok(agyErrors.some((e) => /Foreign folder \.claude-plugin/.test(e)), agyErrors.join(' | '));
    assert.ok(agyErrors.some((e) => /key "maxTurns"/.test(e)), agyErrors.join(' | '));

    const agents = bundleInto(root, 'agents');
    fs.writeFileSync(path.join(agents, 'plugin.json'), '{}');
    const agentsErrors = compare(agents, 'agents').errors;
    assert.ok(agentsErrors.some((e) => /Harness plugin manifest/.test(e)), agentsErrors.join(' | '));

    // An empty folder counts as absent on disk, as it does in a dry run.
    const emptyFolder = bundleInto(makeTempDest(), 'antigravity');
    fs.mkdirSync(path.join(emptyFolder, '.claude-plugin'));
    assert.deepEqual(compare(emptyFolder, 'antigravity').errors, []);

    const only = installer.validatePlannedBundle(claude, 'claude', [path.join(claude, 'plugin.json')], new Map());
    assert.ok(only.errors.some((e) => /Missing \.claude-plugin\/plugin\.json/.test(e)));
    assert.ok(only.errors.some((e) => /Foreign manifest plugin\.json/.test(e)));
  });

  it('bundle --dry-run exits 2 when the planned bundle would fail validation', () => {
    // A copy of the build with a foreign tool name in its Claude tool map: the
    // rendered agents would carry "read_file", so the dry run must stop.
    const copy = makeTempDest();
    const repo = path.resolve(__dirname, '..');
    fs.cpSync(path.join(repo, 'src'), path.join(copy, 'src'), { recursive: true });
    for (const f of ['README.md', 'LICENSE']) fs.copyFileSync(path.join(repo, f), path.join(copy, f));
    fs.mkdirSync(path.join(copy, 'build'));
    const source = fs.readFileSync(INSTALL_CLI, 'utf8');
    const broken = source.replace("claude: { tools: ['Read', 'Grep', 'Glob'],", "claude: { tools: ['read_file', 'Grep', 'Glob'],");
    assert.notEqual(broken, source);
    fs.writeFileSync(path.join(copy, 'build', 'build.mjs'), broken);
    const out = path.join(copy, 'out');
    const res = spawnSync(process.execPath, [path.join(copy, 'build', 'build.mjs'), 'bundle', '--target', 'claude', '--out', out, '--dry-run'], { encoding: 'utf8' });
    assert.equal(res.status, 2, res.stdout + res.stderr);
    assert.match(res.stderr, /\[bibman-build\] CONFIG_ERROR: Bundle claude failed validation: .*tool "read_file" belongs to another harness/);
    assert.ok(!fs.existsSync(out));
  });

  it('stops before writing when a skill or a role points to a script the layout does not have', () => {
    const repo = path.resolve(__dirname, '..');
    for (const file of ['src/skills/telemetry/SKILL.md', 'src/roles/verifier.md', 'src/harness-notes/claude/orchestrator.md']) {
      const copy = makeTempDest();
      fs.cpSync(path.join(repo, 'src'), path.join(copy, 'src'), { recursive: true });
      for (const f of ['README.md', 'LICENSE']) fs.copyFileSync(path.join(repo, f), path.join(copy, f));
      fs.mkdirSync(path.join(copy, 'build'));
      fs.copyFileSync(INSTALL_CLI, path.join(copy, 'build', 'build.mjs'));
      fs.appendFileSync(path.join(copy, file), '\nRun `node skills/telemetry/scripts/renamed.mjs`.\n');
      const out = path.join(copy, 'out');
      for (const extra of [[], ['--dry-run']]) {
        const res = spawnSync(process.execPath, [path.join(copy, 'build', 'build.mjs'), 'bundle', '--target', 'claude', '--out', out, ...extra], { encoding: 'utf8' });
        assert.equal(res.status, 2, file);
        assert.match(res.stderr, /CONFIG_ERROR: Script paths that do not exist in the installed layout: \S+\.md -> skills\/telemetry\/scripts\/renamed\.mjs\./);
        assert.ok(!fs.existsSync(out), file);
      }
    }
  });

  it('build logs use the [bibman-build] prefix', () => {
    const root = makeTempDest();
    const res = runInstaller(['bundle', '--target', 'claude', '--out', path.join(root, 'o'), '--dry-run']);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.startsWith('[bibman-build] '), res.stdout);
    const bad = runInstaller(['bundle', '--target', 'nope', '--out', path.join(root, 'o')]);
    assert.ok(bad.stderr.includes('[bibman-build]'));
    assert.ok(!fs.readFileSync(INSTALL_CLI, 'utf8').includes('[proofstack-installer]'));
  });

  it('doctor accepts block lists without indentation, as the Claude desktop app writes them', async () => {
    const { parseAgentFrontmatter } = await import('../src/doctor/doctor.mjs');
    const indented = parseAgentFrontmatter('---\nname: x\ntools:\n  - Read\n  - Grep\nmaxTurns: 5\n---\nbody');
    const flat = parseAgentFrontmatter('---\nname: x\ntools:\n- Read\n- Grep\nmaxTurns: 5\n---\nbody');
    assert.deepEqual(flat.tools, ['Read', 'Grep']);
    assert.deepEqual(flat.tools, indented.tools);
    assert.equal(flat.maxTurns, '5');

    const claude = bundleInto(makeTempDest(), 'claude');
    const agentsDir = path.join(claude, 'agents');
    for (const file of fs.readdirSync(agentsDir)) {
      const p = path.join(agentsDir, file);
      fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^ {2}- /gm, '- '));
    }
    const res = runDoctor(claude, ['--json'], { CLAUDECODE: '1' });
    assert.equal(res.status, 0, res.stdout);
    assert.equal(JSON.parse(res.stdout).status, 'OK');
  });

  it('doctor rejects a folder that is not a generated bundle', () => {
    const notBundle = makeTempDest();
    fs.mkdirSync(path.join(notBundle, 'scripts'));
    fs.copyFileSync(path.resolve(__dirname, '..', 'src', 'doctor', 'doctor.mjs'), path.join(notBundle, 'scripts', 'doctor.mjs'));
    const res = runDoctor(notBundle, ['--json']);
    assert.equal(res.status, 1);
    assert.equal(JSON.parse(res.stdout).status, 'INVALID_BUNDLE');
  });
});

describe('Per-role models — bibman.config.json (ADR 001, increment 3)', () => {
  /** @param {object} config */
  function writeConfig(config) {
    const file = path.join(makeTempDest(), 'bibman.config.json');
    fs.writeFileSync(file, JSON.stringify(config));
    return file;
  }
  /** @param {string} md @returns {string | undefined} */
  const modelOf = (md) => (/^model: (.+)$/m.exec(md) || [])[1];

  it('resolves role > CLI tier flag > config tier > preset, with midTier falling back to highTier', () => {
    const catalog = installer.loadPresets();
    const config = {
      preset: null,
      tiers: { highTier: 'opus', lowTier: 'cfg-low' },
      roles: { explorer: { model: 'qwen2.5-coder:14b' } }
    };
    const r = installer.resolveRoleModels(catalog, 'default', { config, cliTiers: { lowTier: 'flag-low' } });
    assert.deepEqual(r.roleModels.explorer, { model: 'qwen2.5-coder:14b', modelSource: 'role', effort: 'low' });
    assert.deepEqual(r.roleModels['worker-lite'], { model: 'flag-low', modelSource: 'tier' });
    assert.deepEqual(r.roleModels.lawgiver, { model: 'opus', modelSource: 'tier' });
    assert.deepEqual(r.roleModels.implementer, { model: 'sonnet', modelSource: 'preset' });
    assert.deepEqual(r.roleModels.verifier, { model: 'sonnet', modelSource: 'preset' });

    // antigravity has no midTier: implementer follows highTier and its source.
    const agy = installer.resolveRoleModels(catalog, 'antigravity', { config: { preset: null, tiers: { highTier: 'pro' }, roles: {} } });
    assert.deepEqual(agy.roleModels.implementer, { model: 'pro', modelSource: 'tier' });
    const agyPlain = installer.resolveRoleModels(catalog, 'antigravity');
    assert.deepEqual(agyPlain.roleModels.reviewer, { model: 'inherit', modelSource: 'preset' });
  });

  it('applies --config to every bundle target and records modelSource in .agents/roles.json', () => {
    const configPath = writeConfig({
      schemaVersion: '1.0',
      preset: 'tiered-strict',
      roles: { reviewer: { model: 'opus' }, explorer: { model: 'qwen2.5-coder:14b' } }
    });
    const root = makeTempDest();
    for (const target of ['claude', 'antigravity']) {
      const out = path.join(root, target);
      const res = runInstaller(['bundle', '--target', target, '--out', out, '--config', configPath, '--json']);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(JSON.parse(res.stdout).preset, 'tiered-strict');
      assert.equal(modelOf(fs.readFileSync(path.join(out, 'agents', 'reviewer.md'), 'utf8')), 'opus');
      assert.equal(modelOf(fs.readFileSync(path.join(out, 'agents', 'explorer.md'), 'utf8')), 'qwen2.5-coder:14b');
      assert.equal(modelOf(fs.readFileSync(path.join(out, 'agents', 'lawgiver.md'), 'utf8')), 'opus');
    }
    const agentsOut = path.join(root, 'agents');
    assert.equal(runInstaller(['bundle', '--target', 'agents', '--out', agentsOut, '--config', configPath]).status, 0);
    const roles = JSON.parse(fs.readFileSync(path.join(agentsOut, '.agents', 'roles.json'), 'utf8')).roles;
    assert.deepEqual([roles.reviewer.model, roles.reviewer.modelSource], ['opus', 'role']);
    assert.deepEqual([roles.implementer.model, roles.implementer.modelSource], ['sonnet', 'preset']);

    // --preset on the command line wins over the config preset.
    const res = runInstaller(['bundle', '--target', 'claude', '--out', path.join(root, 'c2'), '--config', configPath, '--preset', 'default', '--json']);
    assert.equal(JSON.parse(res.stdout).preset, 'default');
    assert.equal(JSON.parse(res.stdout).roleModels.reviewer.model, 'opus');
  });

  it('without a config, generated models match the presets exactly', () => {
    const root = makeTempDest();
    const res = runInstaller(['bundle', '--target', 'claude', '--out', path.join(root, 'c'), '--json']);
    const data = JSON.parse(res.stdout);
    for (const [role, rm] of Object.entries(data.roleModels)) {
      assert.notEqual(/** @type {any} */ (rm).modelSource, 'role', role);
    }
    assert.equal(data.roleModels.implementer.model, 'sonnet');
    assert.equal(data.roleModels.lawgiver.model, 'inherit');
  });

  it('fails closed on invalid project configs (exit 2)', () => {
    const bad = [
      { schemaVersion: '2.0' },
      { schemaVersion: '1.0', extra: true },
      { schemaVersion: '1.0', preset: 'nope' },
      { schemaVersion: '1.0', preset: 'toString' },
      { schemaVersion: '1.0', tiers: { superTier: 'x' } },
      { schemaVersion: '1.0', tiers: { highTier: '  ' } },
      { schemaVersion: '1.0', roles: { architect: { model: 'x' } } },
      { schemaVersion: '1.0', roles: { constructor: { model: 'x' } } },
      { schemaVersion: '1.0', roles: { reviewer: { model: '' } } },
      { schemaVersion: '1.0', roles: { reviewer: { model: 'x', tools: ['Bash'] } } },
      { schemaVersion: '1.0', roles: { reviewer: 'opus' } }
    ];
    for (const config of bad) {
      const res = runInstaller(['bundle', '--target', 'claude', '--out', path.join(makeTempDest(), 'x'), '--config', writeConfig(config)]);
      assert.equal(res.status, 2, `Expected exit 2 for ${JSON.stringify(config)}`);
      assert.match(res.stderr, /CONFIG_ERROR/);
    }
    const missing = runInstaller(['bundle', '--target', 'claude', '--out', path.join(makeTempDest(), 'x'), '--config', path.join(makeTempDest(), 'none.json')]);
    assert.equal(missing.status, 2);
  });
});

describe('Role models and effort (ADR 005, increment 2)', () => {
  /** @param {string} root @param {string} target */
  function bundleInto(root, target) {
    const out = path.join(root, target);
    const res = runInstaller(['bundle', '--target', target, '--out', out, '--json']);
    assert.equal(res.status, 0, res.stderr);
    return target === 'agents' ? path.join(out, '.agents') : out;
  }
  /**
   * @param {string} bundleRoot
   * @param {string} projectDir
   * @param {string[]} args
   * @param {Record<string, string>} [extraEnv]
   */
  function runDoctor(bundleRoot, projectDir, args, extraEnv = {}) {
    const env = { ...process.env };
    for (const k of ['CLAUDECODE', 'CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE', 'CLAUDE_CODE_SUBAGENT_EFFORT']) delete env[k];
    Object.assign(env, extraEnv);
    const res = spawnSync(process.execPath, [path.join(bundleRoot, 'scripts', 'doctor.mjs'), '--project', projectDir, ...args], {
      encoding: 'utf8',
      env,
      cwd: projectDir
    });
    return { status: res.status ?? -1, stdout: res.stdout || '', stderr: res.stderr || '' };
  }
  /** @param {string} dir @param {object} doc */
  function writeRunModels(dir, doc) {
    fs.mkdirSync(path.join(dir, '.bibman'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.bibman', 'models.json'), JSON.stringify(doc));
  }

  it('renders effort into Claude agents only, and ships the resolved role table in each plugin bundle', () => {
    const root = makeTempDest();
    const claude = bundleInto(root, 'claude');
    const agy = bundleInto(root, 'antigravity');
    assert.match(fs.readFileSync(path.join(claude, 'agents', 'explorer.md'), 'utf8'), /^effort: low$/m);
    assert.match(fs.readFileSync(path.join(claude, 'agents', 'security-scout.md'), 'utf8'), /^effort: high$/m);
    assert.doesNotMatch(fs.readFileSync(path.join(claude, 'agents', 'verifier.md'), 'utf8'), /^effort:/m, 'verifier runs at the session effort');
    assert.doesNotMatch(fs.readFileSync(path.join(claude, 'agents', 'implementer.md'), 'utf8'), /^effort:/m);
    assert.doesNotMatch(fs.readFileSync(path.join(agy, 'agents', 'explorer.md'), 'utf8'), /^effort:/m);
    const roles = JSON.parse(fs.readFileSync(path.join(claude, 'roles.json'), 'utf8')).roles;
    assert.deepEqual([roles.explorer.tier, roles.explorer.model, roles.explorer.effort], ['readOnly', 'sonnet', 'low']);
    assert.equal(roles.explorer.skillEntry, 'skills/orchestrator/SKILL.md');
    assert.equal(roles.implementer.effort, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(agy, 'roles.json'), 'utf8')).roles.explorer.model, 'flash_lite');
  });

  it('validates effort in the role catalog and in bibman.config.json', async () => {
    const catalog = installer.loadPresets();
    const cfgFile = path.join(makeTempDest(), 'bibman.config.json');
    fs.writeFileSync(cfgFile, JSON.stringify({ schemaVersion: '1.0', roles: { implementer: { effort: 'medium' } } }));
    const cfg = installer.loadProjectConfig(cfgFile, catalog);
    const r = installer.resolveRoleModels(catalog, 'default', { config: cfg });
    assert.deepEqual(r.roleModels.implementer, { model: 'sonnet', modelSource: 'preset', effort: 'medium' });
    fs.writeFileSync(cfgFile, JSON.stringify({ schemaVersion: '1.0', roles: { implementer: { effort: 'turbo' } } }));
    assert.throws(() => installer.loadProjectConfig(cfgFile, catalog), /effort must be one of low, medium, high, xhigh, max/);
    fs.writeFileSync(cfgFile, JSON.stringify({ schemaVersion: '1.0', roles: { implementer: {} } }));
    assert.throws(() => installer.loadProjectConfig(cfgFile, catalog), /at least one of the two/);

    const dir = makeTempDest();
    const rolesFile = path.join(dir, 'roles.json');
    const presetsFile = path.join(dir, 'presets.json');
    fs.copyFileSync(path.resolve(__dirname, '..', 'src', 'presets.json'), presetsFile);
    fs.writeFileSync(
      rolesFile,
      JSON.stringify({ schemaVersion: '1.0', roles: { explorer: { skill: 'orchestrator', tier: 'readOnly', access: 'read-only', effort: 'fast' } } })
    );
    assert.throws(() => installer.loadPresets(presetsFile, rolesFile), /unknown effort "fast"/);

    const { validateBundleEntries } = await import('../src/doctor/doctor.mjs');
    const agent = '---\nname: explorer\ndescription: x\nmodel: flash_lite\ntools:\n  - read_file\neffort: low\n---\nbody\n';
    const { errors } = validateBundleEntries('antigravity', (rel) => rel === 'plugin.json', [{ file: 'explorer.md', content: agent }]);
    assert.ok(errors.some((e) => /key "effort" does not belong in a antigravity agent/.test(e)), errors.join('\n'));
  });

  it('resolves models in layers (--models, .bibman/models.json, bundle) and writes the table for telemetry', () => {
    const claude = bundleInto(makeTempDest(), 'claude');
    const project = makeTempDest();
    writeRunModels(project, { schemaVersion: '1.0', tiers: { midTier: 'opus' }, roles: { verifier: { model: 'haiku' } } });
    const res = runDoctor(claude, project, ['--roles', 'explorer,implementer,reviewer,verifier', '--models', 'reviewer=fable', '--json'], {
      CLAUDECODE: '1'
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    const row = (/** @type {string} */ role) => out.roleModels.find((/** @type {any} */ r) => r.role === role);
    assert.deepEqual(row('explorer'), { role: 'explorer', tier: 'readOnly', model: 'sonnet', effort: 'low', source: 'bundle', launchModel: null });
    assert.deepEqual([row('implementer').model, row('implementer').source, row('implementer').launchModel], ['opus', 'project', 'opus']);
    assert.deepEqual([row('reviewer').model, row('reviewer').source, row('reviewer').launchModel], ['fable', 'invocation', 'fable']);
    assert.deepEqual([row('verifier').model, row('verifier').source], ['haiku', 'project']);
    const written = JSON.parse(fs.readFileSync(path.join(project, '.bibman', 'models.resolved.json'), 'utf8'));
    assert.equal(written.harness, 'claude');
    assert.deepEqual(written.roles.reviewer, { tier: 'midTier', model: 'fable', effort: null, source: 'invocation', launchModel: 'fable' });

    // The text output names the launch model.
    const text = runDoctor(claude, project, ['--roles', 'implementer'], { CLAUDECODE: '1' });
    assert.match(text.stdout, /implementer: opus \(project; launch it with model "opus"\)/);
  });

  it('stops with CONFIG_ERROR (exit 2) on invalid run models', () => {
    const claude = bundleInto(makeTempDest(), 'claude');
    const project = makeTempDest();
    const env = { CLAUDECODE: '1' };
    const fullId = runDoctor(claude, project, ['--roles', 'implementer', '--models', 'implementer=claude-opus-5-5', '--json'], env);
    assert.equal(fullId.status, 2);
    assert.equal(JSON.parse(fullId.stdout).status, 'CONFIG_ERROR');
    assert.match(fullId.stdout, /Claude Code launches take only sonnet, opus, haiku, fable/);
    assert.ok(!fs.existsSync(path.join(project, '.bibman', 'models.resolved.json')));

    const notDeclared = runDoctor(claude, project, ['--roles', 'implementer', '--models', 'reviewer=opus', '--json'], env);
    assert.equal(notDeclared.status, 2);
    assert.match(notDeclared.stdout, /--models names \\"reviewer\\", which is not one of the roles passed with --roles/);

    assert.equal(runDoctor(claude, project, ['--roles', 'implementer', '--models', 'implementer'], env).status, 2);
    assert.equal(runDoctor(claude, project, ['--models', 'implementer=opus'], env).status, 2);

    writeRunModels(project, { schemaVersion: '1.0', roles: { explorer: { effort: 'high' } } });
    const effort = runDoctor(claude, project, ['--roles', 'explorer'], env);
    assert.equal(effort.status, 2);
    assert.match(effort.stdout, /effort cannot change per run/);

    writeRunModels(project, { schemaVersion: '1.0', tiers: { topTier: 'opus' } });
    assert.match(runDoctor(claude, project, ['--roles', 'explorer'], env).stdout, /unknown tier "topTier"/);
    writeRunModels(project, { schemaVersion: '1.0', roles: { integrator: { model: 'opus' } } });
    assert.match(runDoctor(claude, project, ['--roles', 'explorer'], env).stdout, /names "integrator", which this bundle does not install/);
    fs.writeFileSync(path.join(project, '.bibman', 'models.json'), '{ not json');
    assert.match(runDoctor(claude, project, ['--roles', 'explorer'], env).stdout, /is not valid JSON/);
  });

  it('refuses the bundle folder as the project and gives no launch model on CONFIG_ERROR (live M1)', () => {
    const claude = bundleInto(makeTempDest(), 'claude');
    const env = { CLAUDECODE: '1' };
    // A coordinator that runs `cd <bundle root> && node scripts/doctor.mjs …` never sees the project's models.json.
    const inBundle = runDoctor(claude, claude, ['--roles', 'implementer', '--models', 'implementer=opus', '--json'], env);
    assert.equal(inBundle.status, 2, inBundle.stdout);
    const out = JSON.parse(inBundle.stdout);
    assert.equal(out.status, 'CONFIG_ERROR');
    assert.ok(out.configErrors.some((/** @type {string} */ e) => /project folder is the bundle folder/.test(e)), out.configErrors.join('\n'));
    assert.equal(out.roleModels[0].launchModel, null);
    assert.ok(!fs.existsSync(path.join(claude, '.bibman')), 'nothing is written inside the bundle');
    const nested = path.join(claude, 'skills');
    assert.equal(runDoctor(claude, nested, ['--roles', 'implementer'], env).status, 2);

    const project = makeTempDest();
    const text = runDoctor(claude, project, ['--roles', 'implementer', '--models', 'implementer=claude-opus-5-5'], env);
    assert.equal(text.status, 2);
    assert.match(text.stdout, /implementer: claude-opus-5-5 \(invocation\)/);
    assert.doesNotMatch(text.stdout, /launch it with model/);
  });

  it('warns about Claude Code environment overrides without failing', () => {
    const claude = bundleInto(makeTempDest(), 'claude');
    const project = makeTempDest();
    const res = runDoctor(claude, project, ['--roles', 'explorer', '--json'], {
      CLAUDECODE: '1',
      CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1',
      CLAUDE_CODE_SUBAGENT_EFFORT: 'low'
    });
    assert.equal(res.status, 0, res.stdout);
    const warnings = JSON.parse(res.stdout).warnings;
    assert.equal(warnings.length, 2);
    assert.match(warnings[0], /every role runs on haiku/);
    assert.match(warnings[1], /CLAUDE_CODE_SUBAGENT_EFFORT=low/);
    const plain = runDoctor(claude, project, ['--roles', 'explorer', '--json'], { CLAUDECODE: '1' });
    assert.deepEqual(JSON.parse(plain.stdout).warnings, []);
  });

  it('on Antigravity, accepts any model name per launch and notes that effort does not apply', () => {
    const agy = bundleInto(makeTempDest(), 'antigravity');
    const project = makeTempDest();
    const res = runDoctor(agy, project, ['--harness', 'antigravity', '--roles', 'explorer,implementer', '--models', 'implementer=pro', '--json']);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    const out = JSON.parse(res.stdout);
    assert.equal(out.roleModels.find((/** @type {any} */ r) => r.role === 'implementer').launchModel, 'pro');
    assert.ok(out.notes.some((/** @type {string} */ n) => /no per-role effort setting/.test(n)));
    assert.deepEqual(out.warnings, []);
  });
});

describe('Release layout (ADR 001, increment 4)', () => {
  it('the agents bundle keeps everything under .agents/ so extracting it never touches project files', () => {
    const out = path.join(makeTempDest(), 'agents');
    assert.equal(runInstaller(['bundle', '--target', 'agents', '--out', out]).status, 0);
    assert.deepEqual(fs.readdirSync(out), ['.agents']);
    assert.ok(fs.existsSync(path.join(out, '.agents', 'bibman-orchestrator', 'LICENSE')));
    assert.ok(fs.existsSync(path.join(out, '.agents', 'bibman-orchestrator', 'README.md')));
  });

  it('the release workflow packages one zip per harness and checks the tag against the manifest version', () => {
    const wf = fs.readFileSync(path.resolve(__dirname, '..', '.github', 'workflows', 'rust-release.yml'), 'utf8');
    assert.match(wf, /for TARGET in claude antigravity agents; do/);
    assert.match(wf, /bibman-orchestrator-\$\{TARGET\}-\$\{VERSION\}\.zip/);
    assert.match(wf, /does not match manifest version/);
    assert.match(wf, /subject-path: dist-plugin\/\*\.zip/);
    assert.doesNotMatch(wf, /bibman-orchestrator-antigravity-plugin\.zip/);
  });
});

describe('skills CLI discovery', () => {
  it('skills.sh.json points the skills CLI at src/skills, where every SKILL.md lives', () => {
    const root = path.resolve(__dirname, '..');
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'skills.sh.json'), 'utf8'));
    assert.deepEqual(cfg.paths, ['./src/skills']);
    for (const skill of ['orchestrator', 'proofstack', 'security-audit', 'telemetry']) {
      assert.ok(fs.existsSync(path.join(root, 'src', 'skills', skill, 'SKILL.md')), skill);
    }
  });
});

describe('Limits and token controls (ADR 005, increment 4)', () => {
  it('derives maxTurns from the step budget: twice maxSteps, never under 20', () => {
    assert.equal(installer.maxTurnsFromBudget({ maxSteps: 24 }), 48);
    assert.equal(installer.maxTurnsFromBudget({ maxSteps: 5 }), 20);
    assert.equal(installer.maxTurnsFromBudget({}), null);
    assert.equal(installer.maxTurnsFromBudget(undefined), null);
    assert.equal(installer.maxTurnsFromBudget({ maxSteps: 0 }), null);
  });

  it('renders maxTurns and omitClaudeMd for Claude Code only, and refuses them in the neutral source', () => {
    const neutral = '---\nname: explorer\ndescription: d\naccess: read-only\ntier: readOnly\n---\nbody\n';
    const claude = installer.renderRoleAgent(neutral, { harness: 'claude', model: 'sonnet', maxTurns: 20, omitProjectInstructions: true });
    assert.match(claude, /\nmaxTurns: 20\n/);
    assert.match(claude, /\nomitClaudeMd: true\n/);
    const agy = installer.renderRoleAgent(neutral, { harness: 'antigravity', model: 'flash', maxTurns: 20, omitProjectInstructions: true });
    assert.doesNotMatch(agy, /maxTurns|omitClaudeMd/);
    assert.throws(
      () => installer.renderRoleAgent(neutral.replace('tier: readOnly', 'tier: readOnly\nmaxTurns: 15'), { harness: 'claude', model: 'sonnet' }),
      /must not declare "maxTurns"/
    );
  });

  it('validates omitProjectInstructions in the role catalog', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-omit-'));
    try {
      const rolesFile = path.join(dir, 'roles.json');
      const presetsFile = path.join(dir, 'presets.json');
      fs.copyFileSync(path.resolve(__dirname, '..', 'src', 'presets.json'), presetsFile);
      fs.writeFileSync(
        rolesFile,
        JSON.stringify({ schemaVersion: '1.0', roles: { explorer: { skill: 'orchestrator', tier: 'readOnly', access: 'read-only', omitProjectInstructions: 'yes' } } })
      );
      assert.throws(() => installer.loadPresets(presetsFile, rolesFile), /omitProjectInstructions must be true or false/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
