#!/usr/bin/env node
// @ts-check

/**
 * Bibman Orchestrator bundle doctor (zero dependencies, zero tokens).
 *
 * Ships inside every generated bundle as `scripts/doctor.mjs` (or `.agents/scripts/doctor.mjs`).
 * It checks that the bundle is internally consistent (manifest and agent tool names belong to the
 * bundle's harness) and that the harness running it is the one the bundle was built for.
 *
 * Exit codes: 0 = OK (harness matches or could not be detected), 1 = invalid bundle or harness
 * mismatch (including a role passed with `--roles` that is missing or has no model), 2 = usage or
 * configuration error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUNDLE_MARKER_FILE = 'bibman-bundle.json';
export const VALID_HARNESSES = Object.freeze(['claude', 'antigravity', 'agents']);

/** Tool names each harness understands; a name from another harness means the wrong bundle. */
const CLAUDE_TOOL_NAMES = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'NotebookEdit']);
const ANTIGRAVITY_TOOL_NAMES = new Set(['read_file', 'write_file', 'edit_file', 'run_command']);

/**
 * Parse flat YAML frontmatter with simple `- item` lists (the shape the build emits).
 * @param {string} markdown
 * @returns {Record<string, string | string[]> | null}
 */
export function parseAgentFrontmatter(markdown) {
  const lines = markdown.split(/\r?\n/);
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end === -1) return null;
  /** @type {Record<string, string | string[]>} */
  const out = Object.create(null);
  let listKey = '';
  for (const line of lines.slice(1, end)) {
    // Block lists may be indented or not (`  - Read` or `- Read`): both are valid YAML,
    // and the Claude desktop app rewrites agent files without the indent on install.
    const item = /^\s*-\s+(.+?)\s*$/.exec(line);
    if (item && listKey) {
      const list = out[listKey];
      if (Array.isArray(list)) list.push(item[1]);
      continue;
    }
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    listKey = value ? '' : key;
    out[key] = value || [];
  }
  return out;
}

/**
 * @param {Record<string, string | string[]>} fm
 * @param {string} key
 * @returns {string[]}
 */
function listField(fm, key) {
  const value = Object.hasOwn(fm, key) ? fm[key] : undefined;
  return Array.isArray(value) ? value : [];
}

/**
 * Check that a bundle folder holds only its own harness's manifest and tool names.
 * For `agents`, `bundleRoot` is the `.agents/` folder.
 * @param {string} bundleRoot
 * @param {string} harness
 * @returns {{ errors: string[], agentsChecked: number }}
 */
export function validateBundle(bundleRoot, harness) {
  // A path counts when it is a file, or a folder that holds at least one file, so the
  // on-disk check and the dry-run check over planned files agree on empty folders.
  const has = (/** @type {string} */ rel) => holdsFile(path.join(bundleRoot, rel));
  /** @type {Array<{ file: string, content: string }>} */
  const agents = [];
  const agentsDir = path.join(bundleRoot, 'agents');
  if (VALID_HARNESSES.includes(harness) && harness !== 'agents' && fs.existsSync(agentsDir)) {
    for (const file of fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'))) {
      agents.push({ file, content: fs.readFileSync(path.join(agentsDir, file), 'utf8') });
    }
  }
  return validateBundleEntries(harness, has, agents);
}

/**
 * @param {string} p
 * @returns {boolean}
 */
function holdsFile(p) {
  let st;
  try { st = fs.statSync(p); } catch { return false; }
  if (!st.isDirectory()) return true;
  return fs.readdirSync(p).some((name) => holdsFile(path.join(p, name)));
}

/**
 * Same checks as `validateBundle`, over an abstract file listing instead of the disk.
 * @param {string} harness
 * @param {(rel: string) => boolean} has true when `rel` is a file, or a folder holding at least one file
 * @param {Array<{ file: string, content: string }>} agents the `.md` files directly under `agents/`
 * @returns {{ errors: string[], agentsChecked: number }}
 */
export function validateBundleEntries(harness, has, agents) {
  /** @type {string[]} */
  const errors = [];
  if (!VALID_HARNESSES.includes(harness)) {
    return { errors: [`Unknown harness "${harness}". Expected: ${VALID_HARNESSES.join(', ')}.`], agentsChecked: 0 };
  }

  if (harness === 'claude') {
    if (!has(path.join('.claude-plugin', 'plugin.json'))) errors.push('Missing .claude-plugin/plugin.json.');
    if (!has(path.join('hooks', 'hooks.json'))) errors.push('Missing hooks/hooks.json (the orchestration guard hook).');
    if (!has(path.join('scripts', 'bibman-hook.mjs'))) errors.push('Missing scripts/bibman-hook.mjs (the orchestration guard hook).');
    if (has('plugin.json')) errors.push('Foreign manifest plugin.json (Antigravity) found in a Claude Code bundle.');
  } else if (harness === 'antigravity') {
    if (!has('plugin.json')) errors.push('Missing plugin.json.');
    if (has(path.join('hooks', 'hooks.json'))) errors.push('Foreign file hooks/hooks.json (Claude Code) found in an Antigravity bundle.');
    if (has('.claude-plugin')) errors.push('Foreign folder .claude-plugin/ (Claude Code) found in an Antigravity bundle.');
  } else {
    if (!has('roles.json')) errors.push('Missing roles.json in the .agents/ bundle.');
    if (has('plugin.json') || has('.claude-plugin')) errors.push('Harness plugin manifest found in the agnostic .agents/ bundle.');
  }

  let agentsChecked = 0;
  if (harness !== 'agents') {
    const own = harness === 'claude' ? CLAUDE_TOOL_NAMES : ANTIGRAVITY_TOOL_NAMES;
    const foreign = harness === 'claude' ? ANTIGRAVITY_TOOL_NAMES : CLAUDE_TOOL_NAMES;
    const sorted = [...agents].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
    for (const { file, content } of sorted) {
      const fm = parseAgentFrontmatter(content);
      agentsChecked += 1;
      if (!fm) {
        errors.push(`agents/${file}: missing or unclosed frontmatter.`);
        continue;
      }
      const tools = listField(fm, 'tools');
      if (tools.length === 0) errors.push(`agents/${file}: declares no tools.`);
      for (const tool of [...tools, ...listField(fm, 'disallowedTools')]) {
        if (foreign.has(tool)) errors.push(`agents/${file}: tool "${tool}" belongs to another harness.`);
        else if (!own.has(tool)) errors.push(`agents/${file}: unknown tool "${tool}".`);
      }
      const forbiddenKeys = harness === 'claude' ? ['mainAgent', 'subagent'] : ['disallowedTools', 'maxTurns'];
      for (const key of [...forbiddenKeys, 'access', 'tier']) {
        if (Object.hasOwn(fm, key)) errors.push(`agents/${file}: key "${key}" does not belong in a ${harness} agent.`);
      }
    }
  }
  return { errors, agentsChecked };
}

/**
 * Check that the roles a run is about to use are installed in the bundle and declare a model, so a
 * coordinator can stop before planning instead of finding a broken role at its first launch (ADR 003).
 * @param {string} bundleRoot
 * @param {string} harness
 * @param {string[]} roles bare role names, for example `implementer`
 * @returns {string[]} errors
 */
export function validateRoles(bundleRoot, harness, roles) {
  /** @type {string[]} */
  const errors = [];
  for (const role of roles) {
    if (!/^[a-z0-9-]+$/.test(role)) {
      errors.push(`Role "${role}" is not a valid role name.`);
      continue;
    }
    if (harness === 'agents') {
      /** @type {any} */
      let doc = null;
      try {
        doc = JSON.parse(fs.readFileSync(path.join(bundleRoot, 'roles.json'), 'utf8'));
      } catch {
        doc = null;
      }
      const declared = doc && doc.roles && typeof doc.roles === 'object' && Object.hasOwn(doc.roles, role) ? doc.roles[role] : null;
      if (!declared) errors.push(`Role "${role}" is not declared in roles.json.`);
      else if (typeof declared.model !== 'string' || !declared.model.trim()) errors.push(`Role "${role}" has no model in roles.json.`);
      continue;
    }
    const file = path.join(bundleRoot, 'agents', `${role}.md`);
    if (!fs.existsSync(file)) {
      errors.push(`Role "${role}" is not installed: agents/${role}.md is missing.`);
      continue;
    }
    const fm = parseAgentFrontmatter(fs.readFileSync(file, 'utf8'));
    const model = fm && Object.hasOwn(fm, 'model') ? fm.model : undefined;
    if (typeof model !== 'string' || !model.trim()) errors.push(`agents/${role}.md: declares no model.`);
  }
  return errors;
}

/**
 * Detect the harness running this process.
 * @param {{ env?: Record<string, string | undefined>, bundleRoot?: string, flag?: string }} [opts]
 * @returns {{ harness: string | null, detectedFrom: string }}
 */
export function detectHarness(opts = {}) {
  if (opts.flag) return { harness: opts.flag, detectedFrom: '--harness' };
  const env = opts.env || process.env;
  if (env.CLAUDECODE === '1') return { harness: 'claude', detectedFrom: 'env CLAUDECODE=1' };
  const normalized = (opts.bundleRoot || '').replace(/\\/g, '/');
  if (/\/\.gemini\//.test(normalized)) return { harness: 'antigravity', detectedFrom: 'install path under .gemini/' };
  if (/\/\.claude\//.test(normalized)) return { harness: 'claude', detectedFrom: 'install path under .claude/' };
  return { harness: null, detectedFrom: 'not detected' };
}

/**
 * Run all checks for one bundle and summarize them.
 * @param {string} bundleRoot
 * @param {{ env?: Record<string, string | undefined>, harnessFlag?: string, roles?: string[] }} [opts]
 */
export function diagnoseBundle(bundleRoot, opts = {}) {
  const markerPath = path.join(bundleRoot, BUNDLE_MARKER_FILE);
  if (!fs.existsSync(markerPath)) {
    return {
      status: 'INVALID_BUNDLE',
      bundleHarness: null,
      runningHarness: null,
      detectedFrom: 'not detected',
      errors: [`Missing ${BUNDLE_MARKER_FILE}: this folder is not a generated Bibman bundle.`],
      notes: []
    };
  }
  /** @type {any} */
  let marker;
  try {
    marker = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch {
    marker = null;
  }
  const bundleHarness = marker && typeof marker.harness === 'string' ? marker.harness : null;
  if (!bundleHarness) {
    return {
      status: 'INVALID_BUNDLE',
      bundleHarness: null,
      runningHarness: null,
      detectedFrom: 'not detected',
      errors: [`${BUNDLE_MARKER_FILE} has no valid "harness".`],
      notes: []
    };
  }
  const { errors } = validateBundle(bundleRoot, bundleHarness);
  const rolesChecked = opts.roles || [];
  errors.push(...validateRoles(bundleRoot, bundleHarness, rolesChecked));
  const notes = Array.isArray(marker.notes) ? marker.notes.filter((n) => typeof n === 'string') : [];
  const detected = detectHarness({ env: opts.env, bundleRoot, flag: opts.harnessFlag });

  let status = 'OK';
  if (errors.length > 0) status = 'INVALID_BUNDLE';
  else if (detected.harness && bundleHarness !== 'agents' && detected.harness !== bundleHarness) status = 'HARNESS_MISMATCH';
  else if (!detected.harness && bundleHarness !== 'agents') status = 'OK_HARNESS_NOT_DETECTED';

  return {
    status,
    bundleHarness,
    runningHarness: detected.harness,
    detectedFrom: detected.detectedFrom,
    rolesChecked,
    errors,
    notes
  };
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  let json = false;
  /** @type {string | undefined} */
  let harnessFlag;
  /** @type {string | undefined} */
  let bundleArg;
  /** @type {string[]} */
  let roles = [];
  let endRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--end-run') endRun = true;
    else if (a === '--harness' || a === '--bundle' || a === '--roles') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) {
        process.stderr.write(`[bibman-doctor] CONFIG_ERROR: missing value for ${a}\n`);
        return 2;
      }
      if (a === '--harness') harnessFlag = v;
      else if (a === '--roles') roles = v.split(',').map((r) => r.trim()).filter(Boolean);
      else bundleArg = v;
      i++;
    } else if (a === '--help' || a === '-h') {
      process.stdout.write('Usage: doctor.mjs [--harness claude|antigravity|agents] [--bundle <dir>] [--roles <role,role>] [--end-run] [--json]\n');
      return 0;
    } else {
      process.stderr.write(`[bibman-doctor] CONFIG_ERROR: unknown argument "${a}"\n`);
      return 2;
    }
  }
  if (endRun) {
    // The Claude Code guard hook sees this command and closes the session's orchestration run; nothing else to do.
    process.stdout.write(json ? JSON.stringify({ schemaVersion: '1.0', status: 'RUN_ENDED' }) + '\n' : 'Bibman orchestration run ended.\n');
    return 0;
  }
  if (harnessFlag && !VALID_HARNESSES.includes(harnessFlag)) {
    process.stderr.write(`[bibman-doctor] CONFIG_ERROR: --harness must be one of ${VALID_HARNESSES.join(', ')}\n`);
    return 2;
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const bundleRoot = path.resolve(bundleArg || path.join(scriptDir, '..'));
  const result = diagnoseBundle(bundleRoot, { harnessFlag, roles });

  if (json) {
    process.stdout.write(JSON.stringify({ schemaVersion: '1.0', ...result }, null, 2) + '\n');
  } else {
    const lines = [
      `Bibman bundle doctor: ${result.status}`,
      `- Bundle built for: ${result.bundleHarness || 'unknown'}`,
      `- Running harness: ${result.runningHarness || 'not detected'} (${result.detectedFrom})`,
      ...(result.rolesChecked && result.rolesChecked.length > 0 ? [`- Roles checked: ${result.rolesChecked.join(', ')}`] : [])
    ];
    for (const e of result.errors) lines.push(`- ERROR: ${e}`);
    for (const n of result.notes) lines.push(`- NOTE: ${n}`);
    if (result.status === 'HARNESS_MISMATCH') {
      lines.push(`- FIX: install the ${result.runningHarness} bundle instead of the ${result.bundleHarness} one.`);
    }
    process.stdout.write(lines.join('\n') + '\n');
  }
  return result.status === 'INVALID_BUNDLE' || result.status === 'HARNESS_MISMATCH' ? 1 : 0;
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
