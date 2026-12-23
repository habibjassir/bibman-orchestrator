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
const DEFAULT_NODE_GATE = path.join(REPO_ROOT, 'src/skills/proofstack/scripts/gate.mjs');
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
      assert.ok(
        Object.hasOwn(data.profiles, name) && Array.isArray(data.profiles[name]),
        `Missing profile ${name}`
      );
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

  it('Shield 4: says which checks failed, from the whole output, and nothing extra for a passing command', () => {
    const noisy = [
      "console.log('ok 1 - rejects Error');",
      "console.log('not ok 2 - LAW-01: split(100, 3)');",
      "console.log('  error: expected 34, got 33  ');",
      "console.log('  error: |-');",
      "console.log('  name: AssertionError');",
      "for (let i = 0; i < 2000; i += 1) console.log('filler line ' + i);",
      'process.exit(1);'
    ].join('\n');
    const quiet = "for (let i = 1; i <= 30; i += 1) console.log('step ' + i); process.exit(1);";
    const repo = createTempGitRepo({ 'src/impl.js': 'export const ok = true;\n', 'noisy.mjs': noisy, 'quiet.mjs': quiet });
    const node = `"${process.execPath}"`;
    const { lawsPath } = freezeSpec(repo, {
      taskId: 'cmd-lines-01',
      profiles: ['generic'],
      lawFiles: [],
      ownedFiles: ['src/impl.js'],
      verifyCommands: [
        { name: 'noisy', cmd: `${node} noisy.mjs` },
        { name: 'quiet', cmd: `${node} quiet.mjs` },
        { name: 'fine', cmd: `${node} -e "console.log(1)"` }
      ]
    });
    const [a, b, c] = JSON.parse(runEngine(['verify', '--laws', lawsPath, '--json'], repo).stdout).shields.commands.results;
    assert.deepEqual(a.failureLines, ['not ok 2 - LAW-01: split(100, 3)', '  error: expected 34, got 33']);
    assert.deepEqual(b.failureLines, Array.from({ length: 12 }, (_, i) => `step ${i + 19}`));
    assert.equal(c.failureLines, undefined);
    const text = runEngine(['verify', '--laws', lawsPath], repo).stdout;
    assert.match(text, /cmd\[noisy\]: exit=1 \(\d+ms\)\r?\n {9}\| not ok 2 - LAW-01: split\(100, 3\)\r?\n {9}\| {3}error: expected 34, got 33/);
    assert.doesNotMatch(text, /rejects Error/);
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

  it('Baseline: detects committed out-of-scope edits, anti-cheat, renames, and staged-only bypasses', () => {
    const repo = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n',
      'src/b.ts': 'export const b = 1;\n'
    });

    const { lawsPath, initOut } = freezeSpec(repo, {
      taskId: 'commit-bypass-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/a.ts'],
      maxDiffLines: 10,
      verifyCommands: [{ name: 'pass', cmd: `"${process.execPath}" -e "process.exit(0)"` }]
    });
    assert.match(initOut.baseCommit, /^[a-f0-9]{40}$/);

    // 1. Out-of-scope edit + as any + git commit -> GATE_FAILED (never bypassed by committing)
    writeRepoFiles(repo, {
      'src/a.ts': 'export const a = (1 as any);\n',
      'src/b.ts': 'export const b = 2;\n'
    });
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-m', 'sneaky commit']);

    const commitRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(commitRes.status, 1);
    const commitProof = JSON.parse(commitRes.stdout);
    assert.equal(commitProof.verdict, 'GATE_FAILED');
    assert.equal(commitProof.baselineMode, 'baseCommit');
    assert.equal(commitProof.shields.ownership.status, 'VIOLATION');
    assert.ok(commitProof.shields.ownership.unauthorizedFiles.includes('src/b.ts'));
    assert.equal(commitProof.shields.antiCheat.status, 'VIOLATION');
    assert.ok(commitProof.shields.antiCheat.diffLines > 0);
    assert.ok(commitProof.shields.antiCheat.findings.some((f) => f.ruleId === 'ts-as-any'));

    // 2. Rename into unauthorized path, committed -> GATE_FAILED
    const repoRename = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n'
    });
    const renameFrozen = freezeSpec(repoRename, {
      taskId: 'rename-commit-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/a.ts'],
      verifyCommands: []
    });
    git(repoRename, ['mv', 'src/a.ts', 'src/sneaky.ts']);
    git(repoRename, ['commit', '-m', 'rename to unauthorized path']);
    const renameRes = runEngine(['verify', '--laws', renameFrozen.lawsPath, '--json'], repoRename);
    assert.equal(renameRes.status, 1);
    const renameProof = JSON.parse(renameRes.stdout);
    assert.equal(renameProof.shields.ownership.status, 'VIOLATION');
    assert.ok(renameProof.shields.ownership.unauthorizedFiles.includes('src/sneaky.ts'));

    // 3. Staged-only change (no commit) -> GATE_FAILED
    const repoStaged = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n',
      'src/b.ts': 'export const b = 1;\n'
    });
    const stagedFrozen = freezeSpec(repoStaged, {
      taskId: 'staged-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/a.ts'],
      verifyCommands: []
    });
    writeRepoFiles(repoStaged, {
      'src/a.ts': 'export const a = (1 as any);\n',
      'src/b.ts': 'export const b = 2;\n'
    });
    git(repoStaged, ['add', '-A']);
    const stagedRes = runEngine(['verify', '--laws', stagedFrozen.lawsPath, '--json'], repoStaged);
    assert.equal(stagedRes.status, 1);
    const stagedProof = JSON.parse(stagedRes.stdout);
    assert.equal(stagedProof.shields.ownership.status, 'VIOLATION');
    assert.ok(stagedProof.shields.ownership.unauthorizedFiles.includes('src/b.ts'));
    assert.equal(stagedProof.shields.antiCheat.status, 'VIOLATION');
    assert.ok(stagedProof.shields.antiCheat.findings.some((f) => f.ruleId === 'ts-as-any'));
  });

  it('Baseline: fails on history rewrite (amend/reset) and invalidates receipt on post-verify commit', () => {
    const repo = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n'
    });
    const { lawsPath, initOut } = freezeSpec(repo, {
      taskId: 'history-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/a.ts'],
      verifyCommands: [{ name: 'pass', cmd: `"${process.execPath}" -e "process.exit(0)"` }]
    });

    // Clean owned edit, verify passes -> commit after verify must stale check-receipt (HEAD changed)
    writeRepoFiles(repo, { 'src/a.ts': 'export const a = 2;\n' });
    const passRes = runEngine(
      ['verify', '--laws', lawsPath, '--expected-laws-sha256', initOut.lawsManifestSha256, '--json'],
      repo
    );
    assert.equal(passRes.status, 0);
    const passProof = JSON.parse(passRes.stdout);
    assert.equal(passProof.anchorStatus, 'ANCHORED');
    assert.equal(passProof.baselineMode, 'baseCommit');

    git(repo, ['add', 'src/a.ts']);
    git(repo, ['commit', '-m', 'post-verify commit']);
    const afterCommitCheck = runEngine(
      [
        'check-receipt',
        '--laws',
        lawsPath,
        '--proof',
        '.proofstack/history-01.proof.json',
        '--expected-laws-sha256',
        initOut.lawsManifestSha256,
        '--json'
      ],
      repo
    );
    assert.equal(afterCommitCheck.status, 1);
    const afterCommitData = JSON.parse(afterCommitCheck.stdout);
    assert.equal(afterCommitData.status, 'STALE_OR_INVALID');

    // History rewrite: reset back and amend baseCommit -> verify MUST exit 1 (history DIVERGED, not exit 2)
    git(repo, ['reset', '--hard', 'HEAD~1']);
    git(repo, ['commit', '--amend', '--allow-empty', '-m', 'rewritten base']);
    const amendRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(amendRes.status, 1);
    const amendProof = JSON.parse(amendRes.stdout);
    assert.equal(amendProof.verdict, 'GATE_FAILED');
    assert.equal(amendProof.shields.ownership.status, 'VIOLATION');
    assert.equal(amendProof.shields.ownership.historyStatus, 'DIVERGED');
  });

  it('Anchoring: exposes legacy-HEAD downgrade and enforces --expected-laws-sha256 on verify & check-receipt', () => {
    const repo = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n',
      'src/b.ts': 'export const b = 1;\n'
    });
    const { lawsPath, initOut } = freezeSpec(repo, {
      taskId: 'anchor-01',
      profiles: ['generic'],
      lawFiles: [],
      ownedFiles: ['src/a.ts'],
      verifyCommands: []
    });

    const originalSha = initOut.lawsManifestSha256;
    writeRepoFiles(repo, { 'src/a.ts': 'export const a = 2;\n' });

    // Valid anchored verify + check-receipt -> PASS
    const anchoredVerify = runEngine(
      ['verify', '--laws', lawsPath, '--expected-laws-sha256', originalSha, '--json'],
      repo
    );
    assert.equal(anchoredVerify.status, 0);
    assert.equal(JSON.parse(anchoredVerify.stdout).anchorStatus, 'ANCHORED');

    const anchoredCheck = runEngine(
      [
        'check-receipt',
        '--laws',
        lawsPath,
        '--proof',
        '.proofstack/anchor-01.proof.json',
        '--expected-laws-sha256',
        originalSha,
        '--json'
      ],
      repo
    );
    assert.equal(anchoredCheck.status, 0);
    const anchoredCheckData = JSON.parse(anchoredCheck.stdout);
    assert.equal(anchoredCheckData.status, 'VALID');
    assert.equal(anchoredCheckData.anchorStatus, 'ANCHORED');
    assert.equal(anchoredCheckData.baselineMode, 'baseCommit');

    // Alter manifest to widen ownedFiles -> anchored verify catches manifest_hash_mismatch
    const lawsAbs = path.join(repo, lawsPath);
    const tampered = JSON.parse(fs.readFileSync(lawsAbs, 'utf8'));
    tampered.ownedFiles.push('src/b.ts');
    fs.writeFileSync(lawsAbs, JSON.stringify(tampered, null, 2), 'utf8');

    const tamperedVerify = runEngine(
      ['verify', '--laws', lawsPath, '--expected-laws-sha256', originalSha, '--json'],
      repo
    );
    assert.equal(tamperedVerify.status, 1);
    const tamperedVerifyData = JSON.parse(tamperedVerify.stdout);
    assert.equal(tamperedVerifyData.shields.lawsIntegrity.status, 'TAMPERED');

    // Re-verify unanchored with tampered manifest -> check-receipt with original hash catches it
    const unanchoredVerify = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(unanchoredVerify.status, 0);
    assert.equal(JSON.parse(unanchoredVerify.stdout).anchorStatus, 'UNANCHORED');

    const anchoredReject = runEngine(
      [
        'check-receipt',
        '--laws',
        lawsPath,
        '--proof',
        '.proofstack/anchor-01.proof.json',
        '--expected-laws-sha256',
        originalSha,
        '--json'
      ],
      repo
    );
    assert.equal(anchoredReject.status, 1);
    assert.equal(JSON.parse(anchoredReject.stdout).status, 'STALE_OR_INVALID');

    // Deleting baseCommit exposes baselineMode=legacy-HEAD in receipt & check-receipt
    delete tampered.baseCommit;
    fs.writeFileSync(lawsAbs, JSON.stringify(tampered, null, 2), 'utf8');
    const legacyVerify = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(legacyVerify.status, 0);
    const legacyProof = JSON.parse(legacyVerify.stdout);
    assert.equal(legacyProof.baselineMode, 'legacy-HEAD');
    assert.equal(legacyProof.anchorStatus, 'UNANCHORED');
  });

  it('Baseline: allows uncommitted intact lawFiles while still failing when lawFiles are tampered', () => {
    const repo = createTempGitRepo({
      'src/a.ts': 'export const a = 1;\n'
    });
    // Author lawFile WITHOUT committing it prior to init-laws
    writeRepoFiles(repo, {
      'specs/uncommitted.law.mjs': 'export const LAW = true;\n'
    });
    const { lawsPath, initOut } = freezeSpec(repo, {
      taskId: 'uncommitted-law-01',
      profiles: ['generic'],
      lawFiles: ['specs/uncommitted.law.mjs'],
      ownedFiles: ['src/a.ts'],
      verifyCommands: []
    });

    writeRepoFiles(repo, { 'src/a.ts': 'export const a = 2;\n' });
    const passRes = runEngine(
      ['verify', '--laws', lawsPath, '--expected-laws-sha256', initOut.lawsManifestSha256, '--json'],
      repo
    );
    assert.equal(passRes.status, 0);
    const passData = JSON.parse(passRes.stdout);
    assert.equal(passData.shields.lawsIntegrity.status, 'INTACT');
    assert.equal(passData.shields.ownership.status, 'CLEAN');

    // Tampering with the uncommitted lawFile fails BOTH lawsIntegrity and ownership
    writeRepoFiles(repo, {
      'specs/uncommitted.law.mjs': 'export const LAW = false;\n'
    });
    const failRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(failRes.status, 1);
    const failData = JSON.parse(failRes.stdout);
    assert.equal(failData.shields.lawsIntegrity.status, 'TAMPERED');
    assert.equal(failData.shields.ownership.status, 'VIOLATION');
  });

  it('SEC-01: rejects git mode 120000 symlinks and OS symlinks in lawFiles and ownedFiles', () => {
    const repo = createTempGitRepo({
      'src/app.ts': 'export const a = 1;\n'
    });
    const { lawsPath, initOut } = freezeSpec(repo, {
      taskId: 'sym-git-01',
      profiles: ['generic', 'typescript'],
      lawFiles: [],
      ownedFiles: ['src/app.ts'],
      maxDiffLines: 10,
      verifyCommands: []
    });

    // Write 15-line payload with anti-cheat markers inside .proofstack/ (excluded from Shield 2)
    const payload = Array.from({ length: 15 }, (_, i) => `export const v${i} = (1 as any); // @ts-ignore`).join('\n') + '\n';
    writeRepoFiles(repo, { '.proofstack/payload.ts': payload });

    // Replace owned src/app.ts with committed git mode 120000 symlink -> ../.proofstack/payload.ts
    const hashRes = spawnSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: repo,
      input: '../.proofstack/payload.ts',
      encoding: 'utf8'
    });
    assert.equal(hashRes.status, 0, hashRes.stderr);
    const blobSha = hashRes.stdout.trim();
    git(repo, ['update-index', '--replace', '--cacheinfo', `120000,${blobSha},src/app.ts`]);
    git(repo, ['commit', '-m', 'chore: commit symlink bypass attempt']);

    const verifyRes = runEngine(
      ['verify', '--laws', lawsPath, '--expected-laws-sha256', initOut.lawsManifestSha256, '--json'],
      repo
    );
    assert.equal(verifyRes.status, 1);
    const verifyData = JSON.parse(verifyRes.stdout);
    assert.equal(verifyData.verdict, 'GATE_FAILED');
    assert.equal(verifyData.shields.ownership.status, 'VIOLATION');
    assert.ok(verifyData.shields.ownership.symlinkViolations.includes('src/app.ts'));
    assert.ok(verifyData.shields.ownership.unauthorizedFiles.includes('src/app.ts'));
    assert.equal(verifyData.shields.antiCheat.status, 'VIOLATION');
    assert.ok(verifyData.shields.antiCheat.findings.some((f) => f.ruleId === 'gate-symlink'));

    // Also test real OS symlinks when the host OS allows unprivileged symlinkSync
    const symProbeRepo = createTempGitRepo({
      'laws/real.law.mjs': 'export const LAW = true;\n',
      'src/app.ts': 'export const a = 1;\n'
    });
    const probeLink = path.join(symProbeRepo, 'laws', 'link.law.mjs');
    let canCreateSymlinks = false;
    try {
      fs.symlinkSync('real.law.mjs', probeLink, 'file');
      canCreateSymlinks = true;
    } catch {
      canCreateSymlinks = false;
    }

    if (canCreateSymlinks) {
      // 1. init-laws refuses symlinked lawFile with ConfigError (exit 2)
      const badLawSpec = path.join(symProbeRepo, '.proofstack', 'sym-law.json');
      fs.mkdirSync(path.dirname(badLawSpec), { recursive: true });
      fs.writeFileSync(
        badLawSpec,
        JSON.stringify({
          taskId: 'sym-law-01',
          profiles: ['generic'],
          lawFiles: ['laws/link.law.mjs'],
          ownedFiles: ['src/app.ts']
        }),
        'utf8'
      );
      assert.equal(runEngine(['init-laws', '--from-spec', '.proofstack/sym-law.json'], symProbeRepo).status, 2);

      // 2. Replacing frozen lawFile with symlink -> TAMPERED (symlink_violation)
      fs.rmSync(probeLink);
      const osFrozen = freezeSpec(symProbeRepo, {
        taskId: 'sym-os-01',
        profiles: ['generic', 'typescript'],
        lawFiles: ['laws/real.law.mjs'],
        ownedFiles: ['src/app.ts'],
        verifyCommands: []
      });
      fs.rmSync(path.join(symProbeRepo, 'laws/real.law.mjs'));
      fs.symlinkSync('../src/app.ts', path.join(symProbeRepo, 'laws/real.law.mjs'), 'file');
      const tamperRes = runEngine(['verify', '--laws', osFrozen.lawsPath, '--json'], symProbeRepo);
      assert.equal(tamperRes.status, 1);
      const tamperProof = JSON.parse(tamperRes.stdout);
      assert.equal(tamperProof.shields.lawsIntegrity.status, 'TAMPERED');
      assert.equal(tamperProof.shields.lawsIntegrity.violations[0].reason, 'symlink_violation');

      // Restore lawFile, replace ownedFile with symlink -> .proofstack/payload.ts & add external untracked symlink
      fs.rmSync(path.join(symProbeRepo, 'laws/real.law.mjs'));
      writeRepoFiles(symProbeRepo, {
        'laws/real.law.mjs': 'export const LAW = true;\n',
        '.proofstack/payload.ts': 'export const p = (1 as any);\n'
      });
      const extSecret = path.join(os.tmpdir(), `proofstack-ext-${process.pid}-${Date.now()}.txt`);
      fs.writeFileSync(extSecret, 'SECRET_OUTSIDE_WORKSPACE\n', 'utf8');
      try {
        fs.rmSync(path.join(symProbeRepo, 'src/app.ts'));
        fs.symlinkSync('../.proofstack/payload.ts', path.join(symProbeRepo, 'src/app.ts'), 'file');
        fs.symlinkSync(extSecret, path.join(symProbeRepo, 'src/escape.txt'), 'file');
        const symVerify = runEngine(['verify', '--laws', osFrozen.lawsPath, '--json'], symProbeRepo);
        assert.equal(symVerify.status, 1);
        const symData = JSON.parse(symVerify.stdout);
        assert.equal(symData.shields.ownership.status, 'VIOLATION');
        assert.ok(symData.shields.ownership.symlinkViolations.includes('src/app.ts'));
        assert.ok(symData.shields.ownership.symlinkViolations.includes('src/escape.txt'));
        assert.equal(symData.shields.antiCheat.status, 'VIOLATION');
        assert.ok(symData.shields.antiCheat.findings.some((f) => f.ruleId === 'gate-symlink'));
        assert.ok(!symVerify.stdout.includes('SECRET_OUTSIDE_WORKSPACE'));
      } finally {
        fs.rmSync(extSecret, { force: true });
      }

      // 3. Dangling symlink retargeting & removal must invalidate workspaceFingerprint in check-receipt
      const dangleRepo = createTempGitRepo({
        'src/app.ts': 'export const a = 1;\n'
      });
      const dangleFrozen = freezeSpec(dangleRepo, {
        taskId: 'sym-dangle-01',
        profiles: ['generic'],
        lawFiles: [],
        ownedFiles: ['src/app.ts'],
        verifyCommands: []
      });
      const danglePath = path.join(dangleRepo, 'src', 'dangle.ts');
      fs.symlinkSync('../nonexistent-target-one', danglePath, 'file');

      const verifyDangle1 = runEngine(['verify', '--laws', dangleFrozen.lawsPath, '--json'], dangleRepo);
      assert.equal(verifyDangle1.status, 1);
      const dangleProof1 = JSON.parse(verifyDangle1.stdout);

      fs.rmSync(danglePath);
      fs.symlinkSync('../nonexistent-target-two', danglePath, 'file');

      const retargetReceipt = runEngine(
        [
          'check-receipt',
          '--laws',
          dangleFrozen.lawsPath,
          '--proof',
          '.proofstack/sym-dangle-01.proof.json',
          '--json'
        ],
        dangleRepo
      );
      assert.equal(retargetReceipt.status, 1);
      const retargetData = JSON.parse(retargetReceipt.stdout);
      assert.equal(retargetData.status, 'STALE_OR_INVALID');
      assert.ok(
        retargetData.reasons.some((r) => /workspaceFingerprint mismatch/i.test(r)),
        `Expected workspaceFingerprint mismatch after retarget, got: ${JSON.stringify(retargetData.reasons)}`
      );

      const verifyDangle2 = runEngine(['verify', '--laws', dangleFrozen.lawsPath, '--json'], dangleRepo);
      assert.equal(verifyDangle2.status, 1);
      const dangleProof2 = JSON.parse(verifyDangle2.stdout);
      assert.notEqual(dangleProof1.workspaceFingerprint, dangleProof2.workspaceFingerprint);

      fs.rmSync(danglePath);
      const removedReceipt = runEngine(
        [
          'check-receipt',
          '--laws',
          dangleFrozen.lawsPath,
          '--proof',
          '.proofstack/sym-dangle-01.proof.json',
          '--json'
        ],
        dangleRepo
      );
      assert.equal(removedReceipt.status, 1);
      const removedData = JSON.parse(removedReceipt.stdout);
      assert.equal(removedData.status, 'STALE_OR_INVALID');
      assert.ok(
        removedData.reasons.some((r) => /workspaceFingerprint mismatch/i.test(r)),
        `Expected workspaceFingerprint mismatch after symlink removal, got: ${JSON.stringify(removedData.reasons)}`
      );
    }
  });

  it('LAW-07: CLI init-laws & verify with scanMode=code-aware across TS, Rust, Python, Go and rule targets', () => {
    const repo = createTempGitRepo({
      'src/app.ts': '/*\n * existing doc\n */\nexport const v = 1;\n',
      'src/lib.rs': 'pub fn base() -> i32 { 1 }\n',
      'src/app.py': 'def base():\n    return 1\n',
      'src/main.go': 'package main\nfunc base() {}\n'
    });

    const { lawsPath } = freezeSpec(repo, {
      taskId: 'code-aware-01',
      playbook: 'feature',
      scanMode: 'code-aware',
      profiles: ['generic', 'typescript', 'rust', 'python', 'go'],
      extraAntiCheatRules: [
        {
          id: 'custom-code-eol',
          pattern: 'dangerousCall\\([^)]*\\);\\s*$',
          description: 'Banned dangerousCall statement even before trailing comment',
          target: 'code'
        },
        {
          id: 'custom-comment-only',
          pattern: 'BYPASS_AUDIT',
          description: 'Audit bypass tag in comment',
          target: 'comment'
        }
      ],
      lawFiles: [],
      ownedFiles: ['src/app.ts', 'src/lib.rs', 'src/app.py', 'src/main.go'],
      verifyCommands: []
    });

    const manifest = JSON.parse(fs.readFileSync(path.join(repo, lawsPath), 'utf8'));
    assert.equal(manifest.scanMode, 'code-aware');

    // False-positive traps across all 4 languages, including line added inside an existing multi-line block comment
    writeRepoFiles(repo, {
      'src/app.ts': [
        '/*',
        ' * as any and it.skip() inside existing block comment',
        ' */',
        'export const v = 1;',
        'const msg = "as any @ts-ignore it.skip() TODO BYPASS_AUDIT dangerousCall(x);";',
        'const tpl = `hello ${1 + 1} world`;'
      ].join('\n') + '\n',
      'src/lib.rs': [
        'pub fn base() -> i32 { 1 }',
        "pub fn ok<'a>(s: &'a str) -> &'a str {",
        '    let doc = r#"unsafe { todo!(); }"#;',
        '    /* /* nested unsafe { */ still comment */',
        '    s',
        '}'
      ].join('\n') + '\n',
      'src/app.py': [
        'def base():',
        '    return 1',
        '"""',
        'raise NotImplementedError',
        '# type: ignore',
        '@pytest.mark.skip',
        '"""',
        'x = "# noqa raise NotImplementedError"'
      ].join('\n') + '\n',
      'src/main.go': [
        'package main',
        'func base() {}',
        'const doc = `// nolint',
        't.Skip()`'
      ].join('\n') + '\n'
    });

    const lineRes = runEngine(['verify', '--laws', lawsPath, '--scan-mode', 'line', '--json'], repo);
    assert.equal(lineRes.status, 1);
    const lineProof = JSON.parse(lineRes.stdout);
    assert.equal(lineProof.verdict, 'GATE_FAILED');
    assert.equal(lineProof.shields.antiCheat.scanMode, 'line');
    assert.ok(lineProof.shields.antiCheat.findings.length > 0);

    const awareRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(awareRes.status, 0, `${awareRes.stderr}\n${awareRes.stdout}`);
    const awareProof = JSON.parse(awareRes.stdout);
    assert.equal(awareProof.verdict, 'ALL_LAWS_HOLD');
    assert.equal(awareProof.shields.antiCheat.scanMode, 'code-aware');
    assert.equal(awareProof.shields.antiCheat.findings.length, 0);

    // Genuine violations across all 4 languages + SEC-02 end-anchored code rule despite trailing comment
    writeRepoFiles(repo, {
      'src/app.ts': [
        'export const v = 1;',
        '// @ts-ignore BYPASS_AUDIT',
        'dangerousCall(x); // trailing comment should not evade EOL code rule',
        'const z = `${x as any}`;'
      ].join('\n') + '\n',
      'src/lib.rs': 'pub fn base() -> i32 { 1 }\npub fn f() -> i32 { unsafe { 1 } }\n',
      'src/app.py': 'def base():\n    return 1\ndef g():\n    raise NotImplementedError()\n',
      'src/main.go': 'package main\nfunc base() {}\nfunc f() { _ = 1 // nolint\n}\n'
    });

    const failRes = runEngine(['verify', '--laws', lawsPath, '--json'], repo);
    assert.equal(failRes.status, 1);
    const failProof = JSON.parse(failRes.stdout);
    assert.equal(failProof.verdict, 'GATE_FAILED');
    assert.equal(failProof.shields.antiCheat.scanMode, 'code-aware');
    const foundIds = new Set(failProof.shields.antiCheat.findings.map((f) => f.ruleId));
    for (const expected of [
      'ts-ignore',
      'ts-as-any',
      'rs-unsafe',
      'py-not-implemented',
      'go-nolint',
      'custom-code-eol',
      'custom-comment-only'
    ]) {
      assert.ok(foundIds.has(expected), `Missing genuine finding: ${expected}`);
    }
  });

  it('LAW-08: CLI config error handling & --scan-mode override on init-laws', () => {
    const repo = createTempGitRepo({
      'src/impl.ts': 'export const ok = true;\n'
    });

    const specAbs = path.join(repo, '.proofstack', 'spec.json');
    fs.mkdirSync(path.dirname(specAbs), { recursive: true });
    fs.writeFileSync(
      specAbs,
      JSON.stringify(
        {
          taskId: 'scan-override-01',
          profiles: ['generic', 'typescript'],
          lawFiles: [],
          ownedFiles: ['src/impl.ts'],
          verifyCommands: []
        },
        null,
        2
      ),
      'utf8'
    );

    const overrideRes = runEngine(
      ['init-laws', '--from-spec', '.proofstack/spec.json', '--scan-mode', 'code-aware', '--json'],
      repo
    );
    assert.equal(overrideRes.status, 0, `${overrideRes.stderr}\n${overrideRes.stdout}`);
    const overrideOut = JSON.parse(overrideRes.stdout);
    const manifest = JSON.parse(fs.readFileSync(path.join(repo, overrideOut.lawsPath), 'utf8'));
    assert.equal(manifest.scanMode, 'code-aware');

    const badInitRes = runEngine(
      ['init-laws', '--from-spec', '.proofstack/spec.json', '--scan-mode', 'invalid'],
      repo
    );
    assert.equal(badInitRes.status, 2);

    const badVerifyRes = runEngine(
      ['verify', '--laws', overrideOut.lawsPath, '--scan-mode', 'invalid'],
      repo
    );
    assert.equal(badVerifyRes.status, 2);

    const bogusSpecAbs = path.join(repo, '.proofstack', 'bogus-target.json');
    fs.writeFileSync(
      bogusSpecAbs,
      JSON.stringify(
        {
          taskId: 'bogus-target-01',
          profiles: ['generic'],
          lawFiles: [],
          ownedFiles: ['src/impl.ts'],
          extraAntiCheatRules: [{ id: 'bad', pattern: 'foo', target: 'bogus' }]
        },
        null,
        2
      ),
      'utf8'
    );
    const bogusRes = runEngine(['init-laws', '--from-spec', '.proofstack/bogus-target.json'], repo);
    assert.equal(bogusRes.status, 2);

    // Also verify malformed extraAntiCheatRules[].target is rejected eagerly when loading .laws.json
    const malformedLawsAbs = path.join(repo, '.proofstack', 'malformed-target.laws.json');
    const malformedManifest = JSON.parse(fs.readFileSync(path.join(repo, overrideOut.lawsPath), 'utf8'));
    malformedManifest.extraAntiCheatRules = [{ id: 'bad', pattern: 'foo', target: 'bogus' }];
    fs.writeFileSync(malformedLawsAbs, JSON.stringify(malformedManifest, null, 2), 'utf8');
    const malformedVerifyRes = runEngine(['verify', '--laws', '.proofstack/malformed-target.laws.json'], repo);
    assert.equal(malformedVerifyRes.status, 2);
    const malformedCheckRes = runEngine(
      ['check-receipt', '--laws', '.proofstack/malformed-target.laws.json', '--proof', overrideOut.lawsPath],
      repo
    );
    assert.equal(malformedCheckRes.status, 2);
  });

  it('SEC-03: rejects Object.prototype profile keys (toString, constructor) with CONFIG_ERROR exit 2', () => {
    const repo = createTempGitRepo({
      'src/impl.ts': 'export const ok = true;\n'
    });
    for (const badProfile of ['toString', 'constructor']) {
      const cliRes = runEngine(
        ['init-laws', '--task', 'proto-01', '--owned', 'src/impl.ts', '--profile', badProfile],
        repo
      );
      assert.equal(cliRes.status, 2);
      assert.match(cliRes.stderr, /CONFIG_ERROR/);

      const specRel = `.proofstack/proto-${badProfile}.json`;
      const specAbs = path.join(repo, specRel);
      fs.mkdirSync(path.dirname(specAbs), { recursive: true });
      fs.writeFileSync(
        specAbs,
        JSON.stringify({
          taskId: `proto-${badProfile}`,
          profiles: [badProfile],
          lawFiles: [],
          ownedFiles: ['src/impl.ts']
        }),
        'utf8'
      );
      const specRes = runEngine(['init-laws', '--from-spec', specRel], repo);
      assert.equal(specRes.status, 2);
      assert.match(specRes.stderr, /CONFIG_ERROR/);
    }
  });
});

if (!CUSTOM_ENGINE_CMD) {
  const gate = await import('../../src/skills/proofstack/scripts/gate.mjs');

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

    it('parseGitLsFilesSymlinks extracts mode 120000 paths and excludes .proofstack/', () => {
      const sample = [
        '100644 deadbeef 0\tsrc/regular.ts',
        '120000 cafe1234 0\tsrc/link.ts',
        '120000 cafe5678 0\t.proofstack/ignored.lnk',
        '120000 cafe9999 0\t"src/with spaces.lnk"'
      ].join('\n');
      const symlinks = gate.parseGitLsFilesSymlinks(sample);
      assert.equal(symlinks.has('src/link.ts'), true);
      assert.equal(symlinks.has('src/with spaces.lnk'), true);
      assert.equal(symlinks.has('src/regular.ts'), false);
      assert.equal(symlinks.has('.proofstack/ignored.lnk'), false);
    });
  });

  describe('Node.js 18+ Engine — Code-Aware Lexical Projection Laws', () => {
    it('LAW-01: detectLangSyntax maps file extensions to c-style, rust, go, python, and plain', () => {
      for (const p of [
        'src/app.ts',
        'src/App.tsx',
        'mod.mts',
        'mod.cts',
        'index.js',
        'Comp.jsx',
        'gate.mjs',
        'cfg.cjs',
        'Main.JAVA',
        'SRC/APP.TS'
      ]) {
        assert.equal(gate.detectLangSyntax(p), 'c-style', `Expected c-style for ${p}`);
      }
      for (const p of ['src/lib.rs', 'LIB.RS']) {
        assert.equal(gate.detectLangSyntax(p), 'rust', `Expected rust for ${p}`);
      }
      for (const p of ['main.go', 'pkg/UTIL.GO']) {
        assert.equal(gate.detectLangSyntax(p), 'go', `Expected go for ${p}`);
      }
      for (const p of ['app.py', 'stubs/api.pyi', 'SCRIPT.PY']) {
        assert.equal(gate.detectLangSyntax(p), 'python', `Expected python for ${p}`);
      }
      for (const p of ['Makefile', 'README', 'docs/notes.md', 'config.json']) {
        assert.equal(gate.detectLangSyntax(p), 'plain', `Expected plain for ${p}`);
      }
    });

    it('LAW-02: projectFileLines handles TS/JS strings, escapes, comments, template literals, and CRLF', () => {
      const src = [
        'const dbl = "escaped \\" quote as any @ts-ignore";',
        "const sgl = 'escaped \\' quote as any @ts-ignore';",
        '// @ts-ignore as any TODO',
        '/* multi-line',
        ' * as any TODO',
        ' */',
        'const tpl = `hello ${x as any} world`;',
        'const nested = `${({ a: 1 as any }).a} tail`;',
        'const real = (2 as any);'
      ].join('\r\n') + '\r\n';

      const proj = gate.projectFileLines(src, 'c-style');
      assert.equal(proj.length, 9);
      for (const line of proj) {
        assert.ok(!line.codeText.includes('\r'), 'codeText must strip \\r');
        assert.ok(!line.commentText.includes('\r'), 'commentText must strip \\r');
        assert.ok(!line.rawText.includes('\r'), 'rawText must strip \\r');
      }

      // Line 1-2: double and single quoted strings with escaped quotes hide content
      assert.ok(!proj[0].codeText.includes('as any'));
      assert.ok(!proj[0].commentText.includes('@ts-ignore'));
      assert.ok(proj[0].rawText.includes('as any'));
      assert.ok(!proj[1].codeText.includes('as any'));
      assert.ok(!proj[1].commentText.includes('@ts-ignore'));

      // Line 3: single-line comment hides from codeText, preserves in commentText
      assert.ok(!proj[2].codeText.includes('as any'));
      assert.ok(!proj[2].codeText.includes('@ts-ignore'));
      assert.ok(proj[2].commentText.includes('@ts-ignore'));
      assert.ok(proj[2].commentText.includes('TODO'));

      // Line 4-6: multi-line block comment hides from codeText, preserves in commentText
      assert.ok(!proj[4].codeText.includes('as any'));
      assert.ok(proj[4].commentText.includes('TODO'));

      // Line 7: template literal exposes ${...} in codeText, masks surrounding literal text
      assert.ok(proj[6].codeText.includes('x as any'));
      assert.ok(!proj[6].codeText.includes('hello'));
      assert.ok(!proj[6].codeText.includes('world'));
      assert.ok(!proj[6].commentText.includes('hello'));
      assert.ok(!proj[6].commentText.includes('world'));

      // Line 8: nested braces inside ${...} keep .a in codeText while masking tail outside
      assert.ok(proj[7].codeText.includes('1 as any'));
      assert.ok(proj[7].codeText.includes('.a'));
      assert.ok(!proj[7].codeText.includes('tail'));
      assert.ok(!proj[7].commentText.includes('tail'));

      // Line 9: real code remains in codeText
      assert.ok(proj[8].codeText.includes('2 as any'));
    });

    it('LAW-03: projectFileLines handles Rust lifetimes, chars, raw strings, identifier-r strings, and nested comments', () => {
      const src = [
        "pub fn f<'a>(s: &'a str, t: &'static str, u: &'_ str) -> char {",
        "    let c1 = 'x'; let c2 = '\\''; let c3 = '\\n';",
        '    let raw0 = r"unsafe {}";',
        '    let raw1 = r#"has "inner" and \\" and unsafe { todo!(); }"#;',
        '    let raw_multi = r#"line1',
        'unsafe { todo!(); }',
        '"#;',
        '    let raw_bytes = br#"unsafe {}"#;',
        '    let raw_cstr = cr#"todo!()"#;',
        '    let not_raw = bar"escaped \\" unsafe { 1 }";',
        '    /* outer /* nested unsafe { */ still comment */',
        '    let real = unsafe { 1 };',
        "    'x'",
        '}'
      ].join('\n');

      const proj = gate.projectFileLines(src, 'rust');
      assert.equal(proj.length, 14);

      // Lifetimes stay in codeText and do not swallow subsequent lines
      assert.ok(proj[0].codeText.includes("'a"));
      assert.ok(proj[0].codeText.includes("'static"));
      assert.ok(proj[0].codeText.includes("'_"));

      // Char literals masked in codeText and commentText
      assert.ok(proj[1].codeText.includes('let c1 ='));
      assert.ok(!proj[1].codeText.includes("'x'"));
      assert.ok(!proj[1].codeText.includes("\\'"));
      assert.ok(!proj[1].codeText.includes('\\n'));
      assert.ok(!proj[1].commentText.includes("'x'"));

      // Raw strings (single-line, inner quotes, multi-line, br#, cr#) masked
      assert.ok(!proj[2].codeText.includes('unsafe'));
      assert.ok(!proj[2].commentText.includes('unsafe'));
      assert.ok(!proj[3].codeText.includes('unsafe'));
      assert.ok(!proj[3].codeText.includes('todo!'));
      assert.ok(!proj[5].codeText.includes('unsafe'));
      assert.ok(!proj[5].commentText.includes('todo!'));
      assert.ok(!proj[7].codeText.includes('unsafe'));
      assert.ok(!proj[8].codeText.includes('todo!'));

      // Identifier ending in r before " is normal string, so \" stays escaped and unsafe { 1 } remains masked
      assert.ok(proj[9].codeText.includes('bar'));
      assert.ok(!proj[9].codeText.includes('unsafe'));
      assert.ok(!proj[9].commentText.includes('unsafe'));

      // Nested block comment tracks depth
      assert.ok(!proj[10].codeText.includes('unsafe'));
      assert.ok(!proj[10].codeText.includes('still comment'));
      assert.ok(proj[10].commentText.includes('still comment'));

      // Real unsafe block appears in codeText
      assert.ok(proj[11].codeText.includes('unsafe { 1 }'));
    });

    it('LAW-04: projectFileLines handles Python triple-quoted strings, escapes, and # comments', () => {
      const src = [
        '"""single raise NotImplementedError # type: ignore"""',
        '"""escaped \\""" raise NotImplementedError # type: ignore"""',
        "'''multi",
        "\\''' raise NotImplementedError # noqa",
        "'''",
        '"""backslash \\\\"""',
        'x = 1  # type: ignore # noqa',
        'def real(): raise NotImplementedError()'
      ].join('\n');

      const proj = gate.projectFileLines(src, 'python');
      assert.equal(proj.length, 8);

      for (const idx of [0, 1, 2, 3, 4, 5]) {
        assert.ok(!proj[idx].codeText.includes('NotImplementedError'), `line ${idx + 1} codeText must mask NotImplementedError`);
        assert.ok(!proj[idx].commentText.includes('type: ignore'), `line ${idx + 1} commentText must mask # type: ignore`);
        assert.ok(!proj[idx].commentText.includes('noqa'), `line ${idx + 1} commentText must mask # noqa`);
      }

      // Line 7: # comment preserved in commentText, masked in codeText
      assert.ok(!proj[6].codeText.includes('type: ignore'));
      assert.ok(proj[6].commentText.includes('# type: ignore'));
      assert.ok(proj[6].commentText.includes('# noqa'));

      // Line 8: real code after backslash-terminated triple string appears in codeText
      assert.ok(proj[7].codeText.includes('raise NotImplementedError()'));
    });

    it('LAW-05: projectFileLines handles Go raw backtick strings, Go comments, and plain files', () => {
      const goSrc = [
        'const doc = `// nolint',
        't.Skip()`',
        'x := 1 // nolint',
        't.Skip()'
      ].join('\n');

      const goProj = gate.projectFileLines(goSrc, 'go');
      assert.equal(goProj.length, 4);
      assert.ok(!goProj[0].commentText.includes('nolint'));
      assert.ok(!goProj[0].codeText.includes('nolint'));
      assert.ok(!goProj[1].codeText.includes('t.Skip'));
      assert.ok(!goProj[1].commentText.includes('t.Skip'));
      assert.ok(!goProj[2].codeText.includes('nolint'));
      assert.ok(goProj[2].commentText.includes('// nolint'));
      assert.ok(goProj[3].codeText.includes('t.Skip()'));
      assert.ok(!goProj[3].commentText.includes('t.Skip'));

      const plainSrc = 'line 1 // comment\r\n"quoted as any"\r\n';
      const plainProj = gate.projectFileLines(plainSrc, 'plain');
      assert.equal(plainProj.length, 2);
      assert.deepEqual(plainProj[0], {
        codeText: 'line 1 // comment',
        commentText: 'line 1 // comment',
        rawText: 'line 1 // comment'
      });
      assert.deepEqual(plainProj[1], {
        codeText: '"quoted as any"',
        commentText: '"quoted as any"',
        rawText: '"quoted as any"'
      });
    });

    it('LAW-06: parseScanMode, getAntiCheatRules targets, and scanProjectedLinesForAntiCheat', () => {
      assert.equal(gate.parseScanMode('line'), 'line');
      assert.equal(gate.parseScanMode('code-aware'), 'code-aware');
      assert.throws(() => gate.parseScanMode('ast'));
      assert.throws(() => gate.parseScanMode(''));
      assert.throws(() => gate.parseScanMode(123));

      const allRules = gate.getAntiCheatRules([
        'generic',
        'typescript',
        'javascript',
        'python',
        'rust',
        'go',
        'java'
      ]);
      const byId = new Map(allRules.map((r) => [r.id, r]));

      const expectedComment = [
        'gen-todo-stub',
        'ts-ignore',
        'ts-expect-error',
        'ts-nocheck',
        'ts-eslint-disable',
        'js-eslint-disable',
        'py-type-ignore',
        'py-noqa',
        'go-nolint'
      ];
      const expectedCode = [
        'gen-skip-test',
        'gen-only-test',
        'ts-as-any',
        'py-pytest-skip',
        'py-unittest-skip',
        'py-not-implemented',
        'rs-unsafe',
        'rs-allow-attr',
        'rs-ignore-test',
        'rs-todo-macro',
        'go-skip-test',
        'java-suppress-warnings',
        'java-disabled-test'
      ];

      for (const id of expectedComment) {
        assert.equal(byId.get(id)?.target, 'comment', `Expected comment target for ${id}`);
      }
      for (const id of expectedCode) {
        assert.equal(byId.get(id)?.target, 'code', `Expected code target for ${id}`);
      }

      const customRules = gate.getAntiCheatRules(
        ['generic'],
        [
          { id: 'custom-code', pattern: 'SECRET_CODE', target: 'code' },
          { id: 'custom-comment', pattern: 'SECRET_COMMENT', target: 'comment' },
          { id: 'custom-any', pattern: 'SECRET_ANY', target: 'any' },
          { id: 'custom-default', pattern: 'SECRET_DEFAULT' }
        ]
      );
      const customById = new Map(customRules.map((r) => [r.id, r]));
      assert.equal(customById.get('custom-code')?.target, 'code');
      assert.equal(customById.get('custom-comment')?.target, 'comment');
      assert.equal(customById.get('custom-any')?.target, 'any');
      assert.equal(customById.get('custom-default')?.target, 'any');

      assert.throws(() =>
        gate.getAntiCheatRules(['generic'], [{ id: 'bad-target', pattern: 'x', target: 'string' }])
      );

      const longPadding = 'a'.repeat(180);
      const projections = gate.projectFileLines(
        [
          'const s = "SECRET_CODE SECRET_COMMENT SECRET_ANY";',
          `  const x = (1 as any); // @ts-ignore ${longPadding}  `
        ].join('\n'),
        'c-style'
      );
      const scanRules = gate.getAntiCheatRules(
        ['typescript'],
        [
          { id: 'custom-code', pattern: 'SECRET_CODE', target: 'code' },
          { id: 'custom-comment', pattern: 'SECRET_COMMENT', target: 'comment' },
          { id: 'custom-any', pattern: 'SECRET_ANY', target: 'any' }
        ]
      );

      const findings = gate.scanProjectedLinesForAntiCheat('src/app.ts', [1, 2], projections, scanRules);
      const line1Ids = findings.filter((f) => f.line === 1).map((f) => f.ruleId);
      assert.deepEqual(line1Ids, ['custom-any']);

      const line2Findings = findings.filter((f) => f.line === 2);
      const line2Ids = line2Findings.map((f) => f.ruleId).sort();
      assert.deepEqual(line2Ids, ['ts-as-any', 'ts-ignore']);
      for (const f of line2Findings) {
        assert.equal(f.snippet.length, 160);
        assert.ok(f.snippet.startsWith('const x = (1 as any); // @ts-ignore'));
      }
    });
  });
}
