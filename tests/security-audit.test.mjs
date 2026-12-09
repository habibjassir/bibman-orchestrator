import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as auditScan from '../skills/security-audit/scripts/audit-scan.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const AUDIT_CLI = path.join(REPO_ROOT, 'skills', 'security-audit', 'scripts', 'audit-scan.mjs');
const GATE_CLI = path.join(REPO_ROOT, 'skills', 'proofstack', 'scripts', 'gate.mjs');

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

function makeTempRepo(prefix = 'bibman-secaudit-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  spawnSync('git', ['init'], { cwd: dir, encoding: 'utf8' });
  spawnSync('git', ['config', 'user.name', 'Test Runner'], { cwd: dir, encoding: 'utf8' });
  spawnSync('git', ['config', 'user.email', 'test@users.noreply.github.com'], { cwd: dir, encoding: 'utf8' });
  return dir;
}

/**
 * @param {string[]} args
 * @param {string} [cwd]
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runAuditCli(args, cwd = REPO_ROOT) {
  const res = spawnSync(process.execPath, [AUDIT_CLI, ...args], {
    cwd,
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

describe('Security Audit Pre-Scanner — Pure Detection & Redaction Rules', () => {
  it('detects secrets, PEM headers, and local workstation paths while masking sensitive values in excerpts', () => {
    const fakeGithubPat = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
    const fakeAwsKey = 'AKIA' + '1234567890ABCDEF';
    const pemHeader = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
    const winUserPath = 'C:\\' + 'Users\\' + 'secretdev\\keys\\prod.json';

    const content = [
      `const token = "${fakeGithubPat}";`,
      `const aws = "${fakeAwsKey}";`,
      `const docPlaceholder = "AKIAIOSFODNN7EXAMPLE";`,
      pemHeader,
      `const localCfg = "${winUserPath}";`
    ].join('\n');

    const pointers = auditScan.scanFileContent('src/config.ts', content);
    const rules = pointers.map((p) => p.ruleId);

    assert.ok(rules.includes('SEC-SECRET-TOKEN'));
    assert.ok(rules.includes('SEC-PRIVATE-KEY'));
    assert.ok(rules.includes('SEC-LOCAL-WORKSTATION-PATH'));

    // Official AWS documentation placeholder AKIAIOSFODNN7EXAMPLE must not trigger false pointer
    assert.equal(pointers.some((p) => p.line === 3), false);

    // Every pointer must carry exact file:line, CANDIDATE_REQUIRES_DISPROOF, and masked excerpt
    const serialized = JSON.stringify(pointers);
    assert.doesNotMatch(serialized, new RegExp(fakeGithubPat));
    assert.doesNotMatch(serialized, new RegExp(fakeAwsKey));
    assert.doesNotMatch(serialized, /secretdev/);
    assert.ok(pointers.every((p) => p.verificationStatus === 'CANDIDATE_REQUIRES_DISPROOF'));
    assert.ok(pointers.every((p) => typeof p.line === 'number' && p.line >= 1));
  });

  it('flags tracked .env files while ignoring .env.example and .env.template', () => {
    const envHits = auditScan.scanFileContent('.env.production', 'PORT=3000\n');
    assert.ok(envHits.some((p) => p.ruleId === 'SEC-TRACKED-ENV-OR-CRED'));

    const exampleHits = auditScan.scanFileContent('.env.example', 'PORT=3000\n');
    assert.equal(exampleHits.some((p) => p.ruleId === 'SEC-TRACKED-ENV-OR-CRED'), false);
  });

  it('detects GitHub Actions CI hazards (untrusted expression in run, pull_request_target checkout, write-all, unpinned third-party action)', () => {
    const workflow = [
      'name: Unsafe PR Workflow',
      'on:',
      '  pull_request_target:',
      'permissions: write-all',
      'jobs:',
      '  check:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '        with:',
      '          ref: ${{ github.event.pull_request.head.sha }}',
      '      - uses: thirdparty-org/custom-action@main',
      '      - name: Unsafe title echo',
      '        run: echo "PR: ${{ github.event.pull_request.title }}"'
    ].join('\n');

    const pointers = auditScan.scanFileContent('.github/workflows/unsafe.yml', workflow);
    const rules = new Set(pointers.map((p) => p.ruleId));

    assert.ok(rules.has('CI-BROAD-OR-MISSING-PERMISSIONS'));
    assert.ok(rules.has('CI-PULL-REQUEST-TARGET-CHECKOUT'));
    assert.ok(rules.has('CI-UNPINNED-THIRD-PARTY-ACTION'));
    assert.ok(rules.has('CI-UNTRUSTED-EXPR-IN-RUN'));

    // Official actions/checkout@v4 on line 9 should not be flagged as unpinned third-party
    assert.equal(
      pointers.some((p) => p.ruleId === 'CI-UNPINNED-THIRD-PARTY-ACTION' && p.line === 9),
      false
    );
  });

  it('does not flag safe GitHub Actions workflow with explicit read permissions and env-indirected expressions', () => {
    const safeWorkflow = [
      'name: Safe CI',
      'on: [pull_request]',
      'permissions:',
      '  contents: read',
      'jobs:',
      '  test:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v4',
      '      - uses: thirdparty/tool@0123456789abcdef0123456789abcdef01234567',
      '      - env:',
      '          PR_TITLE: ${{ github.event.pull_request.title }}',
      '        run: echo "$PR_TITLE"'
    ].join('\n');

    const pointers = auditScan.scanFileContent('.github/workflows/safe.yml', safeWorkflow);
    assert.deepEqual(pointers, []);
  });

  it('detects code sinks (eval, interpolated shell exec, disabled TLS, raw SQL interpolation) with exact line numbers', () => {
    const code = [
      'import { exec } from "node:child_process";',
      'export function run(userInput, db) {',
      '  exec(`ls -la ${userInput}`);',
      '  const fn = eval(userInput);',
      '  const agent = { rejectUnauthorized: false };',
      '  return db.query(`SELECT * FROM accounts WHERE email = "${userInput}"`);',
      '}'
    ].join('\n');

    const pointers = auditScan.scanFileContent('src/handler.js', code);
    const byLine = new Map(pointers.map((p) => [p.line, p.ruleId]));

    assert.equal(byLine.get(3), 'SINK-SHELL-INTERPOLATION');
    assert.equal(byLine.get(4), 'SINK-DYNAMIC-CODE-EXEC');
    assert.equal(byLine.get(5), 'SINK-TLS-VERIFICATION-DISABLED');
    assert.equal(byLine.get(6), 'SINK-UNSAFE-HTML-OR-SQL');
  });
});

describe('Security Audit CLI — Workspace Scan, --diff Mode & Proofstack Bugfix Bridge', () => {
  it('scans only added diff lines when --diff <baseRef> is supplied and rejects leading-dash git flag injection', () => {
    const repo = makeTempRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    // Pre-existing legacy line in initial commit
    fs.writeFileSync(path.join(repo, 'src', 'legacy.js'), 'const x = eval("1 + 1");\n', 'utf8');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-m', 'chore: baseline'], { cwd: repo });

    // New unmerged change on top of HEAD
    fs.writeFileSync(
      path.join(repo, 'src', 'new-route.js'),
      'import { execSync } from "node:child_process";\nexport const bad = (arg) => execSync(`cat ${arg}`);\n',
      'utf8'
    );
    spawnSync('git', ['add', '.'], { cwd: repo });

    const fullScan = runAuditCli(['scan', '--workspace', repo, '--json']);
    assert.equal(fullScan.status, 0, fullScan.stderr);
    const fullData = JSON.parse(fullScan.stdout);
    assert.equal(fullData.pointers.length, 2);

    const diffScan = runAuditCli(['scan', '--workspace', repo, '--diff', 'HEAD', '--json']);
    assert.equal(diffScan.status, 0, diffScan.stderr);
    const diffData = JSON.parse(diffScan.stdout);
    assert.equal(diffData.pointers.length, 1);
    assert.equal(diffData.pointers[0].file, 'src/new-route.js');
    assert.equal(diffData.pointers[0].line, 2);

    // Reject git option injection via --diff
    const injectionAttempt = runAuditCli(['scan', '--workspace', repo, '--diff', '--output=/tmp/pwn']);
    assert.equal(injectionAttempt.status, 2);
  });

  it('blueprint subcommand stays read-only on stdout and produces a valid Proofstack bugfix spec accepted by gate.mjs init-laws', () => {
    const repo = makeTempRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    fs.mkdirSync(path.join(repo, '.proofstack'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'auth.js'), 'export const check = () => true;\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'tests', 'sec-01.test.js'), 'throw new Error("Red check failing law");\n', 'utf8');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-m', 'chore: seed'], { cwd: repo });

    const bpRes = runAuditCli([
      'blueprint',
      '--id',
      'SEC-01',
      '--title',
      'Prevent token scope bypass',
      '--profile',
      'javascript',
      '--law-file',
      'tests/sec-01.test.js',
      '--owned-file',
      'src/auth.js',
      '--invariant',
      'Tokens missing required scope must be rejected before handler execution',
      '--verify-cmd',
      'laws=node tests/sec-01.test.js',
      '--max-diff-lines',
      '80',
      '--json'
    ]);
    assert.equal(bpRes.status, 0, bpRes.stderr);
    const spec = JSON.parse(bpRes.stdout);
    assert.equal(spec.playbook, 'bugfix');
    assert.equal(spec.taskId, 'sec-01-prevent-token-scope-bypass');
    assert.deepEqual(spec.profiles, ['generic', 'javascript']);
    assert.deepEqual(spec.lawFiles, ['tests/sec-01.test.js']);
    assert.deepEqual(spec.ownedFiles, ['src/auth.js']);

    // Verify blueprint never mutated the workspace on its own
    const gitStatus = spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });
    assert.equal(gitStatus.stdout.trim(), '');

    // Verify Proofstack gate.mjs init-laws accepts the generated spec seamlessly
    const specPath = path.join(repo, '.proofstack', `${spec.taskId}.spec.json`);
    fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), 'utf8');
    const gateInit = spawnSync(
      process.execPath,
      [GATE_CLI, 'init-laws', '--from-spec', specPath, '--json'],
      { cwd: repo, encoding: 'utf8' }
    );
    assert.equal(gateInit.status, 0, gateInit.stderr);
    const initJson = JSON.parse(gateInit.stdout);
    assert.equal(initJson.status, 'LAWS_FROZEN');

    // Reject overlapping law-file and owned-file or path traversal in blueprint
    const overlapRes = runAuditCli([
      'blueprint',
      '--id',
      'SEC-02',
      '--title',
      'Overlap test',
      '--law-file',
      'src/auth.js',
      '--owned-file',
      'src/auth.js',
      '--invariant',
      'Must fail'
    ]);
    assert.equal(overlapRes.status, 2);

    const traversalRes = runAuditCli([
      'blueprint',
      '--id',
      'SEC-03',
      '--title',
      'Traversal test',
      '--law-file',
      '../outside.test.js',
      '--owned-file',
      'src/auth.js',
      '--invariant',
      'Must fail'
    ]);
    assert.equal(traversalRes.status, 2);
  });
});

describe('Security Audit CLI — Bounded Output for Coordinators (--summary, --path, --max-pointers, fixtures)', () => {
  /** A repo with real sinks in src/ and synthetic ones in tests/ and *.test.* files. */
  function makeMixedRepo() {
    const repo = makeTempRepo();
    fs.mkdirSync(path.join(repo, 'src', 'api'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'api', 'run.js'), 'const out = eval(untrustedInput);\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'src', 'api', 'run.test.js'), 'const x = eval("1 + 1");\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'tests', 'fixture.js'), 'const y = eval("2 + 2");\nconst z = eval("3");\n', 'utf8');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-m', 'chore: fixtures'], { cwd: repo });
    return repo;
  }

  it('tags pointers in test dirs and *.test.* files as likelyFixture', () => {
    assert.equal(auditScan.isLikelyFixturePath('tests/a.js'), true);
    assert.equal(auditScan.isLikelyFixturePath('pkg/__fixtures__/x.json'), true);
    assert.equal(auditScan.isLikelyFixturePath('src/api/run.test.js'), true);
    assert.equal(auditScan.isLikelyFixturePath('src/api/run.js'), false);
    assert.equal(auditScan.isLikelyFixturePath('src/contest/run.js'), false);

    const repo = makeMixedRepo();
    const res = runAuditCli(['scan', '--workspace', repo, '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.pointersCount, 4);
    assert.equal(data.fixturePointers, 3);
    const real = data.pointers.filter((p) => !p.likelyFixture);
    assert.deepEqual(real.map((p) => p.file), ['src/api/run.js']);
  });

  it('--summary returns excerpt-free per-slice counts instead of the pointer list', () => {
    const repo = makeMixedRepo();
    const res = runAuditCli(['scan', '--workspace', repo, '--summary', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.summary, true);
    assert.equal(data.pointers, undefined);
    assert.equal(data.pointersCount, 4);
    assert.equal(data.fixturePointers, 3);
    const byPath = Object.fromEntries(data.slices.map((s) => [s.path, s]));
    assert.equal(byPath['src/api'].pointers, 2);
    assert.equal(byPath['src/api'].fixturePointers, 1);
    assert.equal(byPath.tests.pointers, 2);
    assert.ok(!res.stdout.includes('eval('), 'summary must not carry excerpts');

    const shallow = JSON.parse(runAuditCli(['scan', '--workspace', repo, '--summary', '--summary-depth', '1', '--json']).stdout);
    assert.deepEqual(shallow.slices.map((s) => s.path).sort(), ['src', 'tests']);
  });

  it('--path limits the scan to a slice and rejects paths outside the workspace', () => {
    const repo = makeMixedRepo();
    const res = runAuditCli(['scan', '--workspace', repo, '--path', 'src/api/', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.deepEqual(data.pointers.map((p) => p.file).sort(), ['src/api/run.js', 'src/api/run.test.js']);

    // a prefix matches whole directory names only
    const partial = JSON.parse(runAuditCli(['scan', '--workspace', repo, '--path', 'sr', '--json']).stdout);
    assert.equal(partial.pointersCount, 0);

    assert.equal(runAuditCli(['scan', '--workspace', repo, '--path', '../outside']).status, 2);
    assert.equal(runAuditCli(['scan', '--workspace', repo, '--path', '/etc']).status, 2);
  });

  it('--max-pointers keeps the highest-priority non-fixture pointers and reports what it omitted', () => {
    const repo = makeMixedRepo();
    const res = runAuditCli(['scan', '--workspace', repo, '--max-pointers', '1', '--json']);
    assert.equal(res.status, 0, res.stderr);
    const data = JSON.parse(res.stdout);
    assert.equal(data.pointers.length, 1);
    assert.equal(data.pointers[0].file, 'src/api/run.js');
    assert.equal(data.truncated, true);
    assert.equal(data.omittedPointers, 3);
    assert.equal(data.pointersCount, 4);

    assert.equal(runAuditCli(['scan', '--workspace', repo, '--max-pointers', '0']).status, 2);
    assert.equal(runAuditCli(['scan', '--workspace', repo, '--summary', '--max-pointers', '2']).status, 2);
    assert.equal(runAuditCli(['scan', '--workspace', repo, '--summary-depth', '2']).status, 2);
    assert.equal(runAuditCli(['scan', '--workspace', repo, '--summary', '--compact']).status, 2);
  });

  it('supports --path ., --exclude-fixtures, and --compact without errors', () => {
    const repo = makeTempRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'root-entry.js'), 'const r = eval(rawInput);\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'src', 'app.js'), 'const a = eval(rawInput);\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'tests', 'mock.test.js'), 'const t = eval("ok");\n', 'utf8');
    spawnSync('git', ['add', '.'], { cwd: repo });
    spawnSync('git', ['commit', '-m', 'chore: root and fixtures'], { cwd: repo });

    // --path . matches root-level files only (does not fail normalization)
    const rootRes = runAuditCli(['scan', '--workspace', repo, '--path', '.', '--json']);
    assert.equal(rootRes.status, 0, rootRes.stderr);
    const rootData = JSON.parse(rootRes.stdout);
    assert.deepEqual(rootData.pointers.map((p) => p.file), ['root-entry.js']);

    // --exclude-fixtures omits test/fixture pointers while counting them in fixturePointers
    const noFixRes = runAuditCli(['scan', '--workspace', repo, '--exclude-fixtures', '--json']);
    assert.equal(noFixRes.status, 0, noFixRes.stderr);
    const noFixData = JSON.parse(noFixRes.stdout);
    assert.equal(noFixData.pointersCount, 2);
    assert.equal(noFixData.fixturePointers, 1);
    assert.deepEqual(
      noFixData.pointers.map((p) => p.file).sort(),
      ['root-entry.js', 'src/app.js']
    );

    // --compact strips maskedExcerpt and disproofQuestion from emitted pointers
    const compactRes = runAuditCli([
      'scan',
      '--workspace',
      repo,
      '--exclude-fixtures',
      '--compact',
      '--json'
    ]);
    assert.equal(compactRes.status, 0, compactRes.stderr);
    const compactData = JSON.parse(compactRes.stdout);
    assert.equal(compactData.compact, true);
    assert.equal(compactData.pointers.length, 2);
    for (const ptr of compactData.pointers) {
      assert.equal(ptr.maskedExcerpt, undefined);
      assert.equal(ptr.disproofQuestion, undefined);
      assert.ok(ptr.ruleId && ptr.file && typeof ptr.line === 'number');
    }
  });
});
