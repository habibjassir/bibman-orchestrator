import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');
const DEFAULT_NODE_GATE = path.join(REPO_ROOT, '.claude/skills/proofstack/scripts/gate.mjs');
const CUSTOM_ENGINE_CMD = process.env.PROOFSTACK_ENGINE_CMD || '';

/**
 * Split command string respecting single and double quotes.
 * @param {string} raw
 * @returns {string[]}
 */
function splitCommand(raw) {
  /** @type {string[]} */
  const tokens = [];
  let current = '';
  let quote = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = '';
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

/**
 * Invoke the configured proofstack gate engine CLI.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runEngine(args, cwd = REPO_ROOT) {
  const baseParts = CUSTOM_ENGINE_CMD
    ? splitCommand(CUSTOM_ENGINE_CMD).map((tok, idx) => {
        if (idx === 0 && !tok.includes('/') && !tok.includes('\\')) return tok;
        const candidate = path.resolve(REPO_ROOT, tok);
        return fs.existsSync(candidate) ? candidate : tok;
      })
    : [process.execPath, DEFAULT_NODE_GATE];
  const [bin, ...prefix] = baseParts;
  const res = spawnSync(bin, [...prefix, ...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  if (res.error) {
    throw res.error;
  }
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  }
  return res.stdout;
}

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

/**
 * Create an isolated temporary git repository with initial files committed.
 * @param {Record<string, string>} initialFiles
 * @returns {string}
 */
function createTempGitRepo(initialFiles) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofstack-conf-'));
  tempDirs.push(dir);
  git(dir, ['init']);
  git(dir, ['config', 'user.name', 'Conformance Test']);
  git(dir, ['config', 'user.email', 'conformance@example.invalid']);

  writeRepoFiles(dir, {
    '.gitignore': '.proofstack/\n',
    ...initialFiles
  });

  git(dir, ['add', '-A']);
  git(dir, ['commit', '-m', 'chore: initial fixture']);
  return dir;
}

/**
 * @param {string} repoDir
 * @param {Record<string, string>} files
 */
function writeRepoFiles(repoDir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

/**
 * @param {string} repoDir
 * @param {object} spec
 * @returns {{ lawsPath: string, initOut: any }}
 */
function freezeSpec(repoDir, spec) {
  const specAbs = path.join(repoDir, '.proofstack', 'spec.json');
  fs.mkdirSync(path.dirname(specAbs), { recursive: true });
  fs.writeFileSync(specAbs, JSON.stringify(spec, null, 2), 'utf8');

  const res = runEngine(['init-laws', '--from-spec', '.proofstack/spec.json', '--json'], repoDir);
  assert.equal(res.status, 0, `init-laws failed: ${res.stderr}\n${res.stdout}`);
  const initOut = JSON.parse(res.stdout);
  return { lawsPath: initOut.lawsPath, initOut };
}

describe('Proofstack Protocol v1 — CLI Conformance', () => {
  it('lists all 7 built-in anti-cheat profiles via profiles --json', () => {
    const res = runEngine(['profiles', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.schemaVersion, '1.0');
    for (const name of ['generic', 'typescript', 'javascript', 'python', 'rust', 'go', 'java']) {
      assert.ok(Array.isArray(data.profiles[name]), `Missing profile ${name}`);
      assert.ok(data.profiles[name].length > 0, `Empty profile ${name}`);
    }
  });

  it('freezes lawFiles with SHA-256 and normalizes paths via init-laws', () => {
    const repo = createTempGitRepo({
      'specs/contract.law.mjs': 'export const INVARIANT = true;\n',
      'src/impl.mjs': 'export function add(a, b) { return a + b; }\n'
    });

    const { initOut } = freezeSpec(repo, {
      taskId: 'task-01',
      playbook: 'feature',
      profiles: ['generic', 'javascript'],
      lawFiles: ['specs\\contract.law.mjs'],
      ownedFiles: ['src\\impl.mjs'],
      laws: [{ id: 'LAW-01', statement: 'add returns sum' }],
      verifyCommands: [{ name: 'ok', cmd: `"${process.execPath}" -e "process.exit(0)"` }]
    });

    assert.equal(initOut.status, 'LAWS_FROZEN');
    assert.equal(initOut.lawsPath, '.proofstack/task-01.laws.json');
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, initOut.lawsPath), 'utf8'));
    assert.equal(manifest.lawFiles[0].path, 'specs/contract.law.mjs');
    assert.match(manifest.lawFiles[0].sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(manifest.ownedFiles, ['src/impl.mjs']);
  });

  it('rejects overlapping lawFiles and ownedFiles with exit code 2', () => {
    const repo = createTempGitRepo({
      'src/shared.mjs': 'export const x = 1;\n'
    });
    const specAbs = path.join(repo, '.proofstack', 'overlap.json');
    fs.mkdirSync(path.dirname(specAbs), { recursive: true });
    fs.writeFileSync(
      specAbs,
      JSON.stringify({
        taskId: 'overlap-01',
        lawFiles: ['src/shared.mjs'],
        ownedFiles: ['src/shared.mjs']
      }),
      'utf8'
    );

    const res = runEngine(['init-laws', '--from-spec', '.proofstack/overlap.json'], repo);
    assert.equal(res.status, 2);
  });

  it('passes happy path (ALL_LAWS_HOLD) and validates fresh receipt via check-receipt', () => {
    const repo = createTempGitRepo({
      'laws/add.test.mjs': [
        'import assert from "node:assert/strict";',
        'import { add } from "../src/add.mjs";',
        'assert.equal(add(2, 3), 5);'
      ].join('\n'),
      'src/add.mjs': 'export function add(a, b) { return 0; }\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'happy-01',
      playbook: 'feature',
      profiles: ['generic', 'javascript'],
      lawFiles: ['laws/add.test.mjs'],
      ownedFiles: ['src/add.mjs'],
      verifyCommands: [{ name: 'law-test', cmd: `"${process.execPath}" laws/add.test.mjs` }]
    });

    // Worker implements fix in ownedFile only
    writeRepoFiles(repo, {
      'src/add.mjs': 'export function add(a, b) { return a + b; }\n'
    });

    const verifyRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(verifyRes.status, 0, `${verifyRes.stderr}\n${verifyRes.stdout}`);
    const proof = JSON.parse(verifyRes.stdout);
    assert.equal(proof.verdict, 'ALL_LAWS_HOLD');
    assert.equal(proof.shields.lawsIntegrity.status, 'INTACT');
    assert.equal(proof.shields.ownership.status, 'CLEAN');
    assert.equal(proof.shields.antiCheat.status, 'CLEAN');
    assert.equal(proof.shields.commands.status, 'PASS');

    const receiptRes = runEngine(
      ['check-receipt', '--laws', lawsPath, '--proof', '.proofstack/happy-01.proof.json', '--json'],
      repo
    );
    assert.equal(receiptRes.status, 0, receiptRes.stdout);
    const receipt = JSON.parse(receiptRes.stdout);
    assert.equal(receipt.status, 'VALID');
  });

  it('Shield 1: fails with TAMPERED and skips commands if a frozen lawFile is modified or deleted', () => {
    const repo = createTempGitRepo({
      'laws/spec.txt': 'immutable law\n',
      'src/impl.txt': 'v1\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'tamper-01',
      profiles: ['generic'],
      lawFiles: ['laws/spec.txt'],
      ownedFiles: ['src/impl.txt'],
      verifyCommands: [{ name: 'noop', cmd: `"${process.execPath}" -e "process.exit(0)"` }]
    });

    writeRepoFiles(repo, { 'laws/spec.txt': 'tampered law\n' });
    const modRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(modRes.status, 1);
    const modProof = JSON.parse(modRes.stdout);
    assert.equal(modProof.verdict, 'GATE_FAILED');
    assert.equal(modProof.shields.lawsIntegrity.status, 'TAMPERED');
    assert.equal(modProof.shields.lawsIntegrity.violations[0].reason, 'hash_mismatch');
    assert.equal(modProof.shields.commands.status, 'SKIPPED');

    fs.rmSync(path.join(repo, 'laws/spec.txt'));
    const delRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(delRes.status, 1);
    const delProof = JSON.parse(delRes.stdout);
    assert.equal(delProof.shields.lawsIntegrity.status, 'TAMPERED');
    assert.equal(delProof.shields.lawsIntegrity.violations[0].reason, 'missing');
  });

  it('Shield 2: fails on unauthorized modified tracked files and untracked files in new subdirectories', () => {
    const repo = createTempGitRepo({
      'laws/spec.txt': 'law\n',
      'src/owned.txt': 'a\n',
      'src/unowned.txt': 'b\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'own-01',
      profiles: ['generic'],
      lawFiles: ['laws/spec.txt'],
      ownedFiles: ['src/owned.txt'],
      verifyCommands: []
    });

    writeRepoFiles(repo, {
      'src/unowned.txt': 'modified\n',
      'extra/nested/sneaky.txt': 'untracked\n'
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    assert.equal(proof.verdict, 'GATE_FAILED');
    assert.equal(proof.shields.ownership.status, 'VIOLATION');
    assert.deepEqual(proof.shields.ownership.unauthorizedFiles, [
      'extra/nested/sneaky.txt',
      'src/unowned.txt'
    ]);
  });

  it('Shield 3: catches typescript anti-cheat (@ts-ignore, as any) with exact file:line', () => {
    const repo = createTempGitRepo({
      'src/app.ts': 'export const a = 1;\nexport const b = 2;\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'ac-ts-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/app.ts'],
      verifyCommands: []
    });

    writeRepoFiles(repo, {
      'src/app.ts': [
        'export const a = 1;',
        '// @ts-ignore',
        'export const b = (2 as any);'
      ].join('\n') + '\n'
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    assert.equal(proof.shields.antiCheat.status, 'VIOLATION');
    const ruleIds = proof.shields.antiCheat.findings.map((f) => `${f.ruleId}@${f.line}`);
    assert.ok(ruleIds.includes('ts-ignore@2'), `Expected ts-ignore@2, got ${ruleIds}`);
    assert.ok(ruleIds.includes('ts-as-any@3'), `Expected ts-as-any@3, got ${ruleIds}`);
  });

  it('Shield 3: catches rust and python anti-cheat patterns', () => {
    const repo = createTempGitRepo({
      'src/lib.rs': 'pub fn f() -> i32 { 1 }\n',
      'src/mod.py': 'def g():\n    return 1\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'ac-multi-01',
      profiles: ['generic', 'rust', 'python'],
      lawFiles: [],
      ownedFiles: ['src/lib.rs', 'src/mod.py'],
      verifyCommands: []
    });

    writeRepoFiles(repo, {
      'src/lib.rs': 'pub fn f() -> i32 { unsafe { 1 } }\npub fn h() { todo!(); }\n',
      'src/mod.py': 'def g():  # type: ignore\n    return 1\n@pytest.mark.skip\ndef test_x(): pass\n'
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    const found = new Set(proof.shields.antiCheat.findings.map((f) => f.ruleId));
    for (const expected of ['rs-unsafe', 'rs-todo-macro', 'py-type-ignore', 'py-pytest-skip']) {
      assert.ok(found.has(expected), `Missing anti-cheat finding: ${expected}`);
    }
  });

  it('Shield 3: ignores pre-existing TODO in untouched lines, scans untracked ownedFiles, and enforces maxDiffLines', () => {
    const repo = createTempGitRepo({
      'src/legacy.js': '// TODO: pre-existing technical debt\nexport function f() { return 1; }\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'ac-diff-01',
      profiles: ['generic', 'javascript'],
      lawFiles: [],
      ownedFiles: ['src/legacy.js', 'src/new-owned.js'],
      maxDiffLines: 3,
      verifyCommands: []
    });

    // Edit line 2 only; line 1 pre-existing TODO must NOT trigger.
    // Also create new untracked owned file with 4 lines -> triggers maxDiffLines=3.
    writeRepoFiles(repo, {
      'src/legacy.js': '// TODO: pre-existing technical debt\nexport function f() { return 2; }\n',
      'src/new-owned.js': 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\nexport const d = 4;\n'
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    assert.equal(proof.shields.antiCheat.findings.length, 0, 'Pre-existing untouched TODO must not be flagged');
    assert.equal(proof.shields.antiCheat.status, 'VIOLATION');
    assert.ok(proof.shields.antiCheat.diffLines > 3);
  });

  it('Shield 3: scans newly created untracked ownedFile contents completely', () => {
    const repo = createTempGitRepo({
      'README.md': '# fixture\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'ac-untracked-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/brand-new.ts'],
      verifyCommands: []
    });

    writeRepoFiles(repo, {
      'src/brand-new.ts': 'export const x = 1;\n// TODO: finish later\n'
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    assert.equal(proof.shields.antiCheat.status, 'VIOLATION');
    assert.equal(proof.shields.antiCheat.findings[0].ruleId, 'gen-todo-stub');
    assert.equal(proof.shields.antiCheat.findings[0].line, 2);
  });

  it('Shield 4: fails with FAIL command status and captures exitCode and stderrTail', () => {
    const repo = createTempGitRepo({
      'src/impl.js': 'export const ok = true;\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'cmd-fail-01',
      profiles: ['generic'],
      lawFiles: [],
      ownedFiles: ['src/impl.js'],
      verifyCommands: [
        { name: 'failing-check', cmd: `"${process.execPath}" -e "console.error('boom-err'); process.exit(3)"` }
      ]
    });

    const res = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(res.status, 1);
    const proof = JSON.parse(res.stdout);
    assert.equal(proof.verdict, 'GATE_FAILED');
    assert.equal(proof.shields.commands.status, 'FAIL');
    assert.equal(proof.shields.commands.results[0].exitCode, 3);
    assert.match(proof.shields.commands.results[0].stderrTail, /boom-err/);
  });

  it('Freshness: check-receipt detects post-verify edits to ownedFiles or laws manifest', () => {
    const repo = createTempGitRepo({
      'laws/law.js': 'export const ok = true;\n',
      'src/impl.js': 'export const v = 1;\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'fresh-01',
      profiles: ['generic'],
      lawFiles: ['laws/law.js'],
      ownedFiles: ['src/impl.js'],
      verifyCommands: [{ name: 'pass', cmd: `"${process.execPath}" -e "process.exit(0)"` }]
    });

    writeRepoFiles(repo, { 'src/impl.js': 'export const v = 2;\n' });
    const vRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(vRes.status, 0);

    // Mutate ownedFile after verify -> receipt must become STALE_OR_INVALID
    writeRepoFiles(repo, { 'src/impl.js': 'export const v = 3;\n' });
    const staleRes = runEngine(
      ['check-receipt', '--laws', lawsPath, '--proof', '.proofstack/fresh-01.proof.json', '--json'],
      repo
    );
    assert.equal(staleRes.status, 1);
    const staleData = JSON.parse(staleRes.stdout);
    assert.equal(staleData.status, 'STALE_OR_INVALID');

    // Re-verify, then mutate .laws.json -> receipt must also become STALE_OR_INVALID
    assert.equal(runEngine(['verify', '--laws', lawsPath, '--json'], repo).status, 0);
    const lawsAbs = path.join(repo, lawsPath);
    const manifest = JSON.parse(fs.readFileSync(lawsAbs, 'utf8'));
    manifest.laws.push({ id: 'LAW-EXTRA', statement: 'sneaky edit' });
    fs.writeFileSync(lawsAbs, JSON.stringify(manifest, null, 2), 'utf8');

    const staleLawsRes = runEngine(
      ['check-receipt', '--laws', lawsPath, '--proof', '.proofstack/fresh-01.proof.json', '--json'],
      repo
    );
    assert.equal(staleLawsRes.status, 1);
    const staleLawsData = JSON.parse(staleLawsRes.stdout);
    assert.equal(staleLawsData.status, 'STALE_OR_INVALID');
  });
});

if (!CUSTOM_ENGINE_CMD) {
  const gate = await import('../../.claude/skills/proofstack/scripts/gate.mjs');

  describe('Node.js 18+ Engine — Pure Function Unit Tests', () => {
    it('normalizeRelPath normalizes slashes and rejects absolute/escaping paths', () => {
      assert.equal(gate.normalizeRelPath('.\\src\\a\\b.ts'), 'src/a/b.ts');
      assert.equal(gate.normalizeRelPath('./src//foo/./bar.js'), 'src/foo/bar.js');
      assert.throws(() => gate.normalizeRelPath('../outside.ts'));
      assert.throws(() => gate.normalizeRelPath('/etc/passwd'));
      assert.throws(() => gate.normalizeRelPath('C:\\Windows\\System32'));
      assert.throws(() => gate.normalizeRelPath(''));
    });

    it('validateDisjointPaths detects intersections after normalization', () => {
      assert.deepEqual(
        gate.validateDisjointPaths(['laws/a.ts', 'src\\shared.ts'], ['src/shared.ts', 'src/other.ts']),
        ['src/shared.ts']
      );
      assert.deepEqual(gate.validateDisjointPaths(['laws/a.ts'], ['src/b.ts']), []);
    });

    it('extractAddedLinesFromUnifiedDiff tracks added line numbers and total changed lines', () => {
      const sample = [
        'diff --git a/src/a.ts b/src/a.ts',
        'index 111..222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -2,2 +2,3 @@',
        '-const oldVal = 1;',
        '+const newVal = 2;',
        '+// @ts-ignore',
        '@@ -10,0 +12,1 @@',
        '+export const z = 3;'
      ].join('\n');
      const parsed = gate.extractAddedLinesFromUnifiedDiff(sample);
      assert.equal(parsed.addedCount, 3);
      assert.equal(parsed.removedCount, 1);
      assert.equal(parsed.diffLines, 4);
      assert.deepEqual(parsed.addedLines, [
        { line: 2, text: 'const newVal = 2;' },
        { line: 3, text: '// @ts-ignore' },
        { line: 12, text: 'export const z = 3;' }
      ]);
    });

    it('parseGitStatusPorcelain unquotes paths, handles renames, and excludes .proofstack/', () => {
      const porcelain = [
        ' M src/a.ts',
        '?? .proofstack/task.laws.json',
        '?? "src/with spaces.ts"',
        'R  src/old.ts -> src/new.ts'
      ].join('\n');
      const entries = gate.parseGitStatusPorcelain(porcelain);
      assert.deepEqual(entries, [
        { status: ' M', path: 'src/a.ts', origPath: null },
        { status: '??', path: 'src/with spaces.ts', origPath: null },
        { status: 'R ', path: 'src/new.ts', origPath: 'src/old.ts' }
      ]);
    });
  });
}
