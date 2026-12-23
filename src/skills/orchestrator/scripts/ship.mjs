#!/usr/bin/env node
// @ts-check

/**
 * Bibman ship script (zero dependencies, zero tokens) — ADR 003, decision C.
 *
 * Runs the mechanical git and PR steps of an orchestration from a short JSON spec written by the
 * coordinator, with fixed rules instead of a model improvising git commands:
 *   - never force-pushes, never rewrites history, never pushes a protected branch;
 *   - commits only the files listed in the spec, and refuses when anything else is already staged;
 *   - never commits `.bibman/` (run scratch: script inputs and subagent detail reports);
 *   - uses the configured git identity and refuses when there is none;
 *   - merges worktree branches with a merge commit and aborts cleanly on a conflict.
 *
 * Subcommands: branch | commit | push | pr | ship (commit, push, pr) | merge-worktree
 * Usage: node ship.mjs <subcommand> --spec <file.json> [--dry-run] [--json]
 * Exit codes: 0 = done, 1 = refused or a git/gh step failed, 2 = usage or spec error.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export class SpecError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SpecError';
  }
}

/**
 * Hide credentials that git or gh may echo in their errors: `user:token@` inside URLs, and GitHub tokens.
 * @param {string} text
 */
export function redactSecrets(text) {
  return String(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1***@')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, '***');
}

export class Refusal extends Error {
  /** @param {string} message */
  constructor(message) {
    super(redactSecrets(message));
    this.name = 'Refusal';
  }
}

export const SUBCOMMANDS = Object.freeze(['branch', 'commit', 'push', 'pr', 'ship', 'merge-worktree']);
const SPEC_KEYS = Object.freeze([
  'branch',
  'message',
  'files',
  'remote',
  'base',
  'title',
  'body',
  'draft',
  'utc',
  'protectedBranches',
  'mergeBranch',
  'removeWorktree'
]);
/** Branches `removeWorktree` never deletes, whatever the spec says. */
const LONG_LIVED_BRANCHES = ['main', 'master', 'develop'];
const DEFAULT_PROTECTED = Object.freeze(['main', 'master']);
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]+(?<![./])$/;

/**
 * @typedef {{
 *   branch?: string,
 *   message?: string,
 *   files?: string[],
 *   remote: string,
 *   base?: string,
 *   title?: string,
 *   body?: string,
 *   draft: boolean,
 *   utc: boolean,
 *   protectedBranches: string[],
 *   mergeBranch?: string,
 *   removeWorktree: boolean
 * }} ShipSpec
 */

/**
 * Validate a raw spec object. Unknown keys and malformed values are spec errors, never ignored.
 * @param {unknown} raw
 * @returns {ShipSpec}
 */
export function normalizeSpec(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new SpecError('The spec must be a JSON object.');
  const obj = /** @type {Record<string, unknown>} */ (raw);
  for (const key of Object.keys(obj)) {
    if (!SPEC_KEYS.includes(key)) throw new SpecError(`Unknown spec key "${key}". Allowed: ${SPEC_KEYS.join(', ')}.`);
  }
  const optString = (/** @type {string} */ key) => {
    const v = Object.hasOwn(obj, key) ? obj[key] : undefined;
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || !v.trim()) throw new SpecError(`"${key}" must be a non-empty string.`);
    return v;
  };
  const branch = optString('branch');
  if (branch !== undefined && !BRANCH_RE.test(branch)) throw new SpecError(`"branch" is not a valid branch name: ${branch}`);
  const mergeBranch = optString('mergeBranch');
  if (mergeBranch !== undefined && !BRANCH_RE.test(mergeBranch)) throw new SpecError(`"mergeBranch" is not a valid branch name: ${mergeBranch}`);
  const base = optString('base');
  if (base !== undefined && !BRANCH_RE.test(base)) throw new SpecError(`"base" is not a valid branch name: ${base}`);
  const remote = optString('remote') || 'origin';
  if (!/^(?!-)[A-Za-z0-9._-]+$/.test(remote)) throw new SpecError(`"remote" is not a valid remote name: ${remote}`);

  /** @type {string[] | undefined} */
  let files;
  if (Object.hasOwn(obj, 'files')) {
    if (!Array.isArray(obj.files) || obj.files.length === 0) throw new SpecError('"files" must be a non-empty array of paths.');
    files = obj.files.map((f) => {
      if (typeof f !== 'string' || !f.trim()) throw new SpecError('Every entry of "files" must be a non-empty string.');
      const norm = f.replace(/\\/g, '/');
      if (path.isAbsolute(f) || /^[A-Za-z]:/.test(norm)) throw new SpecError(`"files" entries must be relative to the repository: ${f}`);
      if (norm.split('/').includes('..')) throw new SpecError(`"files" entries must stay inside the repository: ${f}`);
      if (norm.startsWith('-')) throw new SpecError(`"files" entries cannot start with "-": ${f}`);
      return norm;
    });
  }
  /** @type {string[]} */
  let protectedBranches = [...DEFAULT_PROTECTED];
  if (Object.hasOwn(obj, 'protectedBranches')) {
    if (!Array.isArray(obj.protectedBranches) || !obj.protectedBranches.every((b) => typeof b === 'string' && b.trim())) {
      throw new SpecError('"protectedBranches" must be an array of branch names.');
    }
    // The defaults always stay protected; the spec can only add branches.
    protectedBranches = Array.from(new Set([...DEFAULT_PROTECTED, ...obj.protectedBranches]));
  }
  const bool = (/** @type {string} */ key) => {
    const v = Object.hasOwn(obj, key) ? obj[key] : undefined;
    if (v === undefined) return false;
    if (typeof v !== 'boolean') throw new SpecError(`"${key}" must be true or false.`);
    return v;
  };
  return {
    branch,
    message: optString('message'),
    files,
    remote,
    base,
    title: optString('title'),
    body: optString('body'),
    draft: bool('draft'),
    utc: bool('utc'),
    protectedBranches,
    mergeBranch,
    removeWorktree: bool('removeWorktree')
  };
}

/**
 * Check that a spec has what a subcommand needs.
 * @param {string} subcommand
 * @param {ShipSpec} spec
 */
export function requireFields(subcommand, spec) {
  /** @type {Record<string, Array<keyof ShipSpec>>} */
  const needs = {
    branch: ['branch'],
    commit: ['message', 'files'],
    push: [],
    pr: ['base', 'title', 'body'],
    ship: ['message', 'files', 'base', 'title', 'body'],
    'merge-worktree': ['mergeBranch']
  };
  const missing = (Object.hasOwn(needs, subcommand) ? needs[subcommand] : []).filter((k) => spec[k] === undefined);
  if (missing.length > 0) throw new SpecError(`"${subcommand}" needs ${missing.map((k) => `"${k}"`).join(', ')} in the spec.`);
}

/**
 * @typedef {{ cmd: string, args: string[], env?: Record<string, string> }} PlannedCommand
 * @typedef {{ cwd: string, dryRun: boolean, env?: NodeJS.ProcessEnv }} RunContext
 */

/**
 * Run one program with an argument array (no shell), or only record it on a dry run.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ env?: Record<string, string>, readOnly?: boolean }} [opts] readOnly commands also run on a dry run
 */
function run(ctx, log, cmd, args, opts = {}) {
  if (!opts.readOnly) log.push({ cmd, args, ...(opts.env ? { env: opts.env } : {}) });
  if (ctx.dryRun && !opts.readOnly) return { status: 0, stdout: '', stderr: '' };
  const res = spawnSync(cmd, args, {
    cwd: ctx.cwd,
    encoding: 'utf8',
    shell: false,
    env: { ...(ctx.env || process.env), ...(opts.env || {}) }
  });
  if (res.error) throw new Refusal(`Could not run ${cmd}: ${res.error.message}`);
  return { status: res.status ?? 1, stdout: res.stdout || '', stderr: res.stderr || '' };
}

/**
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {string[]} args
 */
function gitRead(ctx, log, args) {
  const res = run(ctx, log, 'git', args, { readOnly: true });
  if (res.status !== 0) throw new Refusal(`git ${args.join(' ')} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout.trim();
}

/**
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function gitWrite(ctx, log, args, env) {
  const res = run(ctx, log, 'git', args, { env });
  if (res.status !== 0) throw new Refusal(`git ${args.join(' ')} failed: ${res.stderr.trim() || res.stdout.trim()}`);
  return res.stdout.trim();
}

/** @param {RunContext} ctx @param {PlannedCommand[]} log */
function currentBranch(ctx, log) {
  const name = gitRead(ctx, log, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (name === 'HEAD') throw new Refusal('HEAD is detached: check out a branch first.');
  return name;
}

/**
 * Create or switch to the spec's branch, refusing a protected one.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
function ensureBranch(ctx, log, spec) {
  const current = currentBranch(ctx, log);
  const target = spec.branch || current;
  if (spec.protectedBranches.includes(target)) {
    throw new Refusal(`Branch "${target}" is protected (${spec.protectedBranches.join(', ')}): work on a feature branch.`);
  }
  if (target !== current) {
    const exists = run(ctx, log, 'git', ['rev-parse', '--verify', '--quiet', `refs/heads/${target}`], { readOnly: true }).status === 0;
    gitWrite(ctx, log, exists ? ['switch', target] : ['switch', '-c', target]);
  }
  return target;
}

/**
 * Stage exactly the spec's files and commit them.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
export function doCommit(ctx, log, spec) {
  const files = /** @type {string[]} */ (spec.files);
  // A listed folder covers the files under it.
  const inSpec = (/** @type {string} */ f) => files.some((x) => f === x || f.startsWith(`${x.replace(/\/+$/, '')}/`));
  const scratch = files.filter((f) => f === '.bibman' || f.startsWith('.bibman/') || f.includes('/.bibman/'));
  if (scratch.length > 0) throw new Refusal(`.bibman/ is run scratch and is never committed: ${scratch.join(', ')}`);
  const name = run(ctx, log, 'git', ['config', 'user.name'], { readOnly: true }).stdout.trim();
  const email = run(ctx, log, 'git', ['config', 'user.email'], { readOnly: true }).stdout.trim();
  if (!name || !email) throw new Refusal('No git identity is configured (user.name and user.email): set it first.');

  const staged = gitRead(ctx, log, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  const extra = staged.filter((f) => !inSpec(f));
  if (extra.length > 0) throw new Refusal(`Files outside the spec are already staged: ${extra.join(', ')}`);
  // Refuse before creating or switching branches, so a refused commit changes nothing.
  const changed = gitRead(ctx, log, ['status', '--porcelain', '-z', '--untracked-files=all', '--', ...files]);
  if (!changed) {
    throw new Refusal(
      'Nothing to commit: the listed files have no changes. Work merged from worktrees is already committed: ship it with push and pr.'
    );
  }

  const branch = ensureBranch(ctx, log, spec);
  gitWrite(ctx, log, ['add', '--', ...files]);
  const after = ctx.dryRun ? files : gitRead(ctx, log, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  if (after.length === 0) throw new Refusal('Nothing to commit: the listed files have no changes.');
  const stray = after.filter((f) => !inSpec(f));
  if (stray.length > 0) throw new Refusal(`Staging picked up files outside the spec: ${stray.join(', ')}`);

  const env = spec.utc ? { TZ: 'UTC' } : undefined;
  gitWrite(ctx, log, ['commit', '-m', /** @type {string} */ (spec.message)], env);
  const sha = ctx.dryRun ? null : gitRead(ctx, log, ['rev-parse', '--short', 'HEAD']);
  return { step: 'commit', branch, files: after, commit: sha, identity: { name, email } };
}

/**
 * Create the run's feature branch from the current branch, or switch to it, before work is merged into it.
 * Protected branches are refused.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
export function doBranch(ctx, log, spec) {
  const from = currentBranch(ctx, log);
  const branch = ensureBranch(ctx, log, spec);
  return { step: 'branch', branch, from };
}

/**
 * Push the current branch with upstream tracking. Never with force.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
export function doPush(ctx, log, spec) {
  const branch = currentBranch(ctx, log);
  if (spec.branch && spec.branch !== branch) throw new Refusal(`The spec names branch "${spec.branch}" but "${branch}" is checked out.`);
  if (spec.protectedBranches.includes(branch)) throw new Refusal(`Branch "${branch}" is protected: it is never pushed by this script.`);
  gitWrite(ctx, log, ['push', '--set-upstream', spec.remote, `HEAD:refs/heads/${branch}`]);
  return { step: 'push', branch, remote: spec.remote };
}

/**
 * Open a pull request with gh, the body passed through a temporary file.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
export function doPr(ctx, log, spec) {
  const branch = currentBranch(ctx, log);
  if (spec.protectedBranches.includes(branch)) throw new Refusal(`Branch "${branch}" is protected: open the PR from a feature branch.`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-ship-'));
  const bodyFile = path.join(tmp, 'body.md');
  try {
    fs.writeFileSync(bodyFile, /** @type {string} */ (spec.body), 'utf8');
    const args = ['pr', 'create', '--base', /** @type {string} */ (spec.base), '--head', branch, '--title', /** @type {string} */ (spec.title), '--body-file', bodyFile];
    if (spec.draft) args.push('--draft');
    const res = run(ctx, log, 'gh', args);
    if (res.status !== 0) throw new Refusal(`gh pr create failed: ${res.stderr.trim() || res.stdout.trim()}`);
    const url = (res.stdout.match(/https?:\/\/\S+/) || [null])[0];
    return { step: 'pr', base: spec.base, head: branch, url };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Merge a worktree's branch into the current branch with a merge commit; abort cleanly on a conflict.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {ShipSpec} spec
 */
export function doMergeWorktree(ctx, log, spec) {
  const into = currentBranch(ctx, log);
  if (spec.protectedBranches.includes(into)) throw new Refusal(`Branch "${into}" is protected: merge worktrees into a feature branch.`);
  const dirty = gitRead(ctx, log, ['status', '--porcelain', '--untracked-files=no']);
  if (dirty) throw new Refusal('The working tree has uncommitted changes to tracked files: commit or ship them first.');
  const from = /** @type {string} */ (spec.mergeBranch);
  if (run(ctx, log, 'git', ['rev-parse', '--verify', '--quiet', `refs/heads/${from}`], { readOnly: true }).status !== 0) {
    throw new Refusal(`Branch "${from}" does not exist.`);
  }
  const env = spec.utc ? { TZ: 'UTC' } : undefined;
  const res = run(ctx, log, 'git', ['merge', '--no-ff', '--no-edit', from], { env });
  if (res.status !== 0) {
    const conflicts = ctx.dryRun ? [] : gitRead(ctx, log, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean);
    if (!ctx.dryRun) run(ctx, log, 'git', ['merge', '--abort']);
    throw new Refusal(
      conflicts.length > 0
        ? `Merge of "${from}" into "${into}" conflicts in: ${conflicts.join(', ')}. The merge was aborted; send the conflict to an integration unit.`
        : `git merge ${from} failed: ${res.stderr.trim() || res.stdout.trim()}`
    );
  }
  /** @type {{ worktree: string | null, removed: boolean, branchDeleted: boolean, reason?: string } | undefined} */
  let cleanup;
  if (spec.removeWorktree) {
    // The cleanup is for a unit's own branch. A long-lived branch merged in (a sync step) is never removed.
    const keep = [...LONG_LIVED_BRANCHES, ...spec.protectedBranches, ...(spec.base ? [spec.base] : [])];
    cleanup = keep.includes(from)
      ? { worktree: null, removed: false, branchDeleted: false, reason: `"${from}" is a long-lived branch: its worktree and the branch were kept.` }
      : removeMergedWorktree(ctx, log, from);
  }
  return { step: 'merge-worktree', from, into, ...(cleanup ? { cleanup } : {}) };
}

/**
 * After a successful merge, remove the worktree that holds the merged branch, then delete the branch.
 * Never forced: a worktree with uncommitted changes is kept and the reason is reported, not thrown. A branch that
 * no worktree holds is kept too: it is not the leftover of a unit.
 * @param {RunContext} ctx
 * @param {PlannedCommand[]} log
 * @param {string} branch
 */
function removeMergedWorktree(ctx, log, branch) {
  const listing = gitRead(ctx, log, ['worktree', 'list', '--porcelain']);
  /** @type {string | null} */
  let worktree = null;
  for (const block of listing.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).map((l) => l.trim());
    const pathLine = lines.find((l) => l.startsWith('worktree '));
    if (pathLine && lines.includes(`branch refs/heads/${branch}`)) worktree = pathLine.slice('worktree '.length);
  }
  if (!worktree) return { worktree: null, removed: false, branchDeleted: false, reason: `No worktree holds "${branch}": the branch was kept.` };
  const res = run(ctx, log, 'git', ['worktree', 'remove', worktree]);
  if (res.status !== 0) {
    return { worktree, removed: false, branchDeleted: false, reason: redactSecrets(res.stderr.trim() || res.stdout.trim()) };
  }
  const del = run(ctx, log, 'git', ['branch', '-d', branch]);
  return {
    worktree,
    removed: true,
    branchDeleted: del.status === 0,
    ...(del.status !== 0 ? { reason: redactSecrets(del.stderr.trim() || del.stdout.trim()) } : {})
  };
}

/**
 * Run one subcommand. `ship` runs commit, push and pr in order and stops at the first failure.
 * @param {string} subcommand
 * @param {ShipSpec} spec
 * @param {RunContext} ctx
 */
export function runShip(subcommand, spec, ctx) {
  requireFields(subcommand, spec);
  gitRead(ctx, [], ['rev-parse', '--is-inside-work-tree']);
  /** @type {PlannedCommand[]} */
  const commands = [];
  /** @type {Array<Record<string, unknown>>} */
  const steps = [];
  const plan = subcommand === 'ship' ? ['commit', 'push', 'pr'] : [subcommand];
  for (const step of plan) {
    if (step === 'branch') steps.push(doBranch(ctx, commands, spec));
    else if (step === 'commit') steps.push(doCommit(ctx, commands, spec));
    else if (step === 'push') steps.push(doPush(ctx, commands, spec));
    else if (step === 'pr') steps.push(doPr(ctx, commands, spec));
    else steps.push(doMergeWorktree(ctx, commands, spec));
  }
  return { steps, commands };
}

/**
 * @param {string[]} argv
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [opts]
 * @returns {number}
 */
export function main(argv, opts = {}) {
  const [subcommand, ...rest] = argv;
  let json = false;
  let dryRun = false;
  /** @type {string | undefined} */
  let specPath;
  const usage = 'Usage: ship.mjs <branch|commit|push|pr|ship|merge-worktree> --spec <file.json> [--dry-run] [--json]';
  /** @param {string} status @param {Record<string, unknown>} extra */
  const emit = (status, extra) => {
    if (json) {
      process.stdout.write(JSON.stringify({ schemaVersion: '1.0', subcommand: subcommand || null, status, dryRun, ...extra }, null, 2) + '\n');
    } else {
      const lines = [`[bibman-ship] ${status}${dryRun ? ' (dry run)' : ''}`];
      for (const s of /** @type {any[]} */ (extra.steps || [])) lines.push(`- ${s.step}: ${JSON.stringify(s)}`);
      for (const c of /** @type {PlannedCommand[]} */ (extra.commands || [])) lines.push(`  $ ${c.cmd} ${c.args.join(' ')}`);
      if (extra.error) lines.push(`- ${status === 'SPEC_ERROR' ? 'ERROR' : 'REFUSED'}: ${extra.error}`);
      process.stdout.write(lines.join('\n') + '\n');
    }
  };
  if (!subcommand || subcommand === '--help' || subcommand === '-h') {
    process.stdout.write(usage + '\n');
    return subcommand ? 0 : 2;
  }
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--json') json = true;
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--spec') {
      specPath = rest[i + 1];
      i++;
    } else {
      process.stderr.write(`[bibman-ship] CONFIG_ERROR: unknown argument "${a}"\n${usage}\n`);
      return 2;
    }
  }
  if (!SUBCOMMANDS.includes(subcommand)) {
    process.stderr.write(`[bibman-ship] CONFIG_ERROR: unknown subcommand "${subcommand}"\n${usage}\n`);
    return 2;
  }
  if (!specPath || specPath.startsWith('--')) {
    process.stderr.write(`[bibman-ship] CONFIG_ERROR: --spec <file.json> is required\n${usage}\n`);
    return 2;
  }
  const cwd = opts.cwd || process.cwd();
  try {
    /** @type {unknown} */
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.resolve(cwd, specPath), 'utf8'));
    } catch (err) {
      throw new SpecError(`Cannot read the spec ${specPath}: ${/** @type {Error} */ (err).message}`);
    }
    const spec = normalizeSpec(raw);
    const result = runShip(subcommand, spec, { cwd, dryRun, env: opts.env });
    emit('DONE', result);
    return 0;
  } catch (err) {
    if (err instanceof SpecError) {
      emit('SPEC_ERROR', { error: err.message });
      return 2;
    }
    if (err instanceof Refusal) {
      emit('REFUSED', { error: err.message });
      return 1;
    }
    throw err;
  }
}

function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url;
  } catch {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isExecutedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}

export const SHIP_SCRIPT_PATH = fileURLToPath(import.meta.url);
