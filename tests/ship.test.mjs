import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as ship from '../src/skills/orchestrator/scripts/ship.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SHIP = path.resolve(__dirname, '..', 'src', 'skills', 'orchestrator', 'scripts', 'ship.mjs');

/** @type {string[]} */
const temps = [];
afterEach(() => {
  while (temps.length) fs.rmSync(/** @type {string} */ (temps.pop()), { recursive: true, force: true });
});

/** A clean environment: no global git config, so tests never depend on the machine's identity. */
function cleanEnv(home) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig') };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {NodeJS.ProcessEnv} env
 */
function git(cwd, args, env) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr}`);
  return res.stdout.trim();
}

/** A repository with one commit on `develop`, a bare remote, and optionally a configured identity. */
function makeRepo({ identity = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-ship-test-'));
  temps.push(root);
  const env = cleanEnv(root);
  const remote = path.join(root, 'remote.git');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  git(root, ['init', '--bare', '-q', remote], env);
  git(repo, ['init', '-q', '-b', 'develop'], env);
  if (identity) {
    git(repo, ['config', 'user.name', 'Test Person'], env);
    git(repo, ['config', 'user.email', 'test@example.invalid'], env);
  }
  git(repo, ['config', 'commit.gpgsign', 'false'], env);
  git(repo, ['remote', 'add', 'origin', remote], env);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  if (identity) {
    git(repo, ['add', 'a.txt'], env);
    git(repo, ['commit', '-q', '-m', 'init'], env);
  }
  return { root, repo, remote, env };
}

/**
 * @param {string} repo
 * @param {NodeJS.ProcessEnv} env
 * @param {string} sub
 * @param {object} spec
 * @param {string[]} [extra]
 */
function runShip(repo, env, sub, spec, extra = []) {
  const specFile = path.join(repo, '.bibman', 'ship.json');
  fs.mkdirSync(path.dirname(specFile), { recursive: true });
  fs.writeFileSync(specFile, JSON.stringify(spec));
  const res = spawnSync(process.execPath, [SHIP, sub, '--spec', '.bibman/ship.json', '--json', ...extra], { cwd: repo, encoding: 'utf8', env });
  return { status: res.status, out: res.stdout ? JSON.parse(res.stdout) : null, stderr: res.stderr };
}

describe('ship.mjs — spec validation', () => {
  it('rejects unknown keys, unsafe paths and bad branch names', () => {
    assert.throws(() => ship.normalizeSpec({ force: true }), /Unknown spec key "force"/);
    assert.throws(() => ship.normalizeSpec({ files: ['../x'] }), /stay inside the repository/);
    assert.throws(() => ship.normalizeSpec({ files: ['a/../../x'] }), /stay inside the repository/);
    assert.throws(() => ship.normalizeSpec({ files: ['C:/x'] }), /relative to the repository/);
    assert.throws(() => ship.normalizeSpec({ files: ['-rf'] }), /cannot start with "-"/);
    assert.throws(() => ship.normalizeSpec({ files: [] }), /non-empty array/);
    assert.throws(() => ship.normalizeSpec({ branch: 'bad..name' }), /not a valid branch name/);
    assert.throws(() => ship.normalizeSpec({ branch: '-x' }), /not a valid branch name/);
    assert.throws(() => ship.normalizeSpec({ draft: 'yes' }), /must be true or false/);
    assert.throws(() => ship.normalizeSpec([]), /JSON object/);
    assert.throws(() => ship.normalizeSpec({ remote: '--force' }), /not a valid remote name/, 'a remote cannot look like an option');
  });

  it('hides credentials that git or gh echo in errors', () => {
    assert.equal(
      ship.redactSecrets("fatal: unable to access 'https://user:s3cret@github.com/o/r.git/'"),
      "fatal: unable to access 'https://***@github.com/o/r.git/'"
    );
    // A fake token built at runtime, so no token-shaped literal sits in the repository.
    const fakeToken = ['gh', 'p_', 'x'.repeat(36)].join('');
    assert.equal(ship.redactSecrets(`token ${fakeToken} rejected`), 'token *** rejected');
    assert.equal(ship.redactSecrets('https://github.com/o/r.git'), 'https://github.com/o/r.git');
    assert.match(new ship.Refusal('push to https://a:b@host/x failed').message, /https:\/\/\*\*\*@host\/x/);
  });

  it('keeps main and master protected even when the spec lists other branches', () => {
    const spec = ship.normalizeSpec({ protectedBranches: ['develop'] });
    assert.deepEqual(spec.protectedBranches, ['main', 'master', 'develop']);
    assert.equal(ship.normalizeSpec({}).remote, 'origin');
  });

  it('names the fields each subcommand needs', () => {
    assert.throws(() => ship.requireFields('commit', ship.normalizeSpec({ files: ['a'] })), /"commit" needs "message"/);
    assert.throws(() => ship.requireFields('pr', ship.normalizeSpec({ base: 'develop' })), /"title", "body"/);
    assert.throws(() => ship.requireFields('merge-worktree', ship.normalizeSpec({})), /"mergeBranch"/);
  });
});

describe('ship.mjs — git steps in a temporary repository', () => {
  it('commits only the listed files on a new feature branch, in UTC when asked, and pushes it', () => {
    const { repo, remote, env } = makeRepo();
    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    fs.writeFileSync(path.join(repo, 'b.txt'), 'not listed\n');
    const res = runShip(repo, env, 'commit', { branch: 'feature/x', message: 'feat: change a', files: ['a.txt'], utc: true });
    assert.equal(res.status, 0, JSON.stringify(res.out) + res.stderr);
    assert.equal(res.out.status, 'DONE');
    assert.deepEqual(res.out.steps[0].files, ['a.txt']);
    assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env), 'feature/x');
    assert.equal(git(repo, ['show', '--name-only', '--format=', 'HEAD'], env), 'a.txt');
    assert.match(git(repo, ['log', '-1', '--format=%aI'], env), /(Z|\+00:00)$/);
    assert.match(git(repo, ['status', '--porcelain'], env), /\?\? b\.txt/);

    const push = runShip(repo, env, 'push', { branch: 'feature/x' });
    assert.equal(push.status, 0, JSON.stringify(push.out));
    assert.equal(git(remote, ['rev-parse', 'refs/heads/feature/x'], env), git(repo, ['rev-parse', 'HEAD'], env));
    assert.ok(push.out.commands.every((c) => !c.args.some((a) => /force|^-f$/.test(a))), 'never forces');
  });

  it('refuses to commit .bibman/, files already staged outside the spec, or without an identity', () => {
    const { repo, env } = makeRepo();
    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    assert.match(runShip(repo, env, 'commit', { message: 'x', files: ['.bibman/ship.json'], branch: 'f/a' }).out.error, /never committed/);

    fs.writeFileSync(path.join(repo, 'c.txt'), 'staged\n');
    git(repo, ['add', 'c.txt'], env);
    const staged = runShip(repo, env, 'commit', { message: 'x', files: ['a.txt'], branch: 'f/a' });
    assert.equal(staged.status, 1);
    assert.match(staged.out.error, /outside the spec are already staged: c\.txt/);

    const bare = makeRepo({ identity: false });
    const noId = runShip(bare.repo, bare.env, 'commit', { message: 'x', files: ['a.txt'], branch: 'f/a' });
    assert.equal(noId.status, 1);
    assert.match(noId.out.error, /No git identity is configured/);
  });

  it('refuses protected branches for commit and push', () => {
    const { repo, env } = makeRepo();
    git(repo, ['switch', '-q', '-c', 'main'], env);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'changed\n');
    assert.match(runShip(repo, env, 'commit', { message: 'x', files: ['a.txt'] }).out.error, /"main" is protected/);
    assert.match(runShip(repo, env, 'push', {}).out.error, /"main" is protected/);
    git(repo, ['switch', '-q', 'develop'], env);
    assert.match(runShip(repo, env, 'push', { protectedBranches: ['develop'] }).out.error, /"develop" is protected/);
  });

  it('reports nothing to commit before touching any branch', () => {
    const { repo, env } = makeRepo();
    const res = runShip(repo, env, 'commit', { message: 'x', files: ['a.txt'], branch: 'f/empty' });
    assert.equal(res.status, 1);
    assert.match(res.out.error, /Nothing to commit.*already committed: ship it with push and pr/);
    assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env), 'develop', 'still on the original branch');
    assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/f/empty'], { cwd: repo, env }).status, 1, 'no branch created');
  });

  it('creates the run branch with the branch step, and refuses a protected one', () => {
    const { repo, env } = makeRepo();
    const res = runShip(repo, env, 'branch', { branch: 'feature/run' });
    assert.equal(res.status, 0, JSON.stringify(res.out));
    assert.deepEqual(res.out.steps[0], { step: 'branch', branch: 'feature/run', from: 'develop' });
    assert.equal(git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'], env), 'feature/run');
    assert.equal(runShip(repo, env, 'branch', { branch: 'feature/run' }).status, 0, 'switching to an existing branch is fine');
    assert.match(runShip(repo, env, 'branch', { branch: 'main' }).out.error, /"main" is protected/);
    assert.equal(runShip(repo, env, 'branch', {}).status, 2, 'branch needs "branch"');
  });

  it('merges a worktree branch with a merge commit and aborts cleanly on a conflict', () => {
    const { repo, env } = makeRepo();
    git(repo, ['switch', '-q', '-c', 'feature/int'], env);
    git(repo, ['branch', 'wu-1'], env);
    git(repo, ['switch', '-q', 'wu-1'], env);
    fs.writeFileSync(path.join(repo, 'w.txt'), 'w\n');
    git(repo, ['add', 'w.txt'], env);
    git(repo, ['commit', '-q', '-m', 'wu-1'], env);
    git(repo, ['switch', '-q', 'feature/int'], env);
    const ok = runShip(repo, env, 'merge-worktree', { mergeBranch: 'wu-1' });
    assert.equal(ok.status, 0, JSON.stringify(ok.out));
    assert.equal(git(repo, ['rev-list', '--parents', '-n', '1', 'HEAD'], env).split(' ').length, 3, 'merge commit with two parents');

    git(repo, ['switch', '-q', '-c', 'wu-2'], env);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'from wu-2\n');
    git(repo, ['commit', '-q', '-am', 'wu-2'], env);
    git(repo, ['switch', '-q', 'feature/int'], env);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'from int\n');
    git(repo, ['commit', '-q', '-am', 'int'], env);
    const conflict = runShip(repo, env, 'merge-worktree', { mergeBranch: 'wu-2' });
    assert.equal(conflict.status, 1);
    assert.match(conflict.out.error, /conflicts in: a\.txt\. The merge was aborted/);
    assert.equal(git(repo, ['status', '--porcelain', '--untracked-files=no'], env), '', 'no half-merged state left');
  });

  it('removes a merged worktree and its branch when asked, and keeps a dirty one with the reason', () => {
    const { root, repo, env } = makeRepo();
    git(repo, ['switch', '-q', '-c', 'feature/int'], env);
    const wt = path.join(root, 'wt-1');
    git(repo, ['worktree', 'add', '-q', '-b', 'wu-1', wt, 'feature/int'], env);
    fs.writeFileSync(path.join(wt, 'w.txt'), 'w\n');
    git(wt, ['add', 'w.txt'], env);
    git(wt, ['commit', '-q', '-m', 'wu-1'], env);
    const ok = runShip(repo, env, 'merge-worktree', { mergeBranch: 'wu-1', removeWorktree: true });
    assert.equal(ok.status, 0, JSON.stringify(ok.out));
    assert.equal(ok.out.steps[0].cleanup.removed, true);
    assert.equal(ok.out.steps[0].cleanup.branchDeleted, true);
    assert.equal(fs.existsSync(wt), false, 'worktree folder removed');
    assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'refs/heads/wu-1'], { cwd: repo, env }).status, 1, 'branch deleted');
    assert.ok(ok.out.commands.every((c) => !c.args.includes('--force') && !c.args.includes('-D')), 'never forced');

    const wt2 = path.join(root, 'wt-2');
    git(repo, ['worktree', 'add', '-q', '-b', 'wu-2', wt2, 'feature/int'], env);
    fs.writeFileSync(path.join(wt2, 'x.txt'), 'x\n');
    git(wt2, ['add', 'x.txt'], env);
    git(wt2, ['commit', '-q', '-m', 'wu-2'], env);
    fs.writeFileSync(path.join(wt2, 'x.txt'), 'uncommitted\n');
    const dirty = runShip(repo, env, 'merge-worktree', { mergeBranch: 'wu-2', removeWorktree: true });
    assert.equal(dirty.status, 0, 'the merge itself succeeded');
    assert.equal(dirty.out.steps[0].cleanup.removed, false);
    assert.ok(dirty.out.steps[0].cleanup.reason, 'the reason is reported');
    assert.equal(fs.existsSync(wt2), true, 'a dirty worktree is kept');
  });

  it('removeWorktree never deletes a long-lived branch, nor a branch no worktree holds', () => {
    const { root, repo, env } = makeRepo();
    git(repo, ['switch', '-q', '-c', 'feature/int'], env);
    const exists = (/** @type {string} */ b) => spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], { cwd: repo, env }).status === 0;
    const wt = path.join(root, 'wt-develop');
    git(repo, ['worktree', 'add', '-q', '-B', 'develop', wt, 'feature/int'], env);
    git(repo, ['branch', 'other'], env);
    for (const [branch, reason] of [['develop', /long-lived branch/], ['other', /No worktree holds "other"/]]) {
      const res = runShip(repo, env, 'merge-worktree', { mergeBranch: branch, removeWorktree: true });
      assert.equal(res.status, 0, JSON.stringify(res.out));
      assert.equal(res.out.steps[0].cleanup.branchDeleted, false);
      assert.match(res.out.steps[0].cleanup.reason, /** @type {RegExp} */ (reason));
      assert.equal(exists(/** @type {string} */ (branch)), true, `${branch} still exists`);
    }
    assert.equal(fs.existsSync(wt), true, 'the develop worktree is kept');
  });

  it('plans the PR with gh on a dry run, without running it', () => {
    const { repo, env } = makeRepo();
    git(repo, ['switch', '-q', '-c', 'feature/pr'], env);
    const res = runShip(repo, env, 'pr', { base: 'develop', title: 'T', body: 'B', draft: true }, ['--dry-run']);
    assert.equal(res.status, 0, JSON.stringify(res.out));
    const gh = res.out.commands.find((c) => c.cmd === 'gh');
    assert.deepEqual(gh.args.slice(0, 8), ['pr', 'create', '--base', 'develop', '--head', 'feature/pr', '--title', 'T']);
    assert.ok(gh.args.includes('--draft'));
  });

  it('exits 2 on a spec error and on bad usage', () => {
    const { repo, env } = makeRepo();
    assert.equal(runShip(repo, env, 'commit', { files: ['a.txt'] }).status, 2);
    const usage = spawnSync(process.execPath, [SHIP, 'deploy', '--spec', 'x.json'], { cwd: repo, encoding: 'utf8', env });
    assert.equal(usage.status, 2);
  });
});
