#!/usr/bin/env node
// @ts-check

/**
 * Bibman Orchestrator bundle doctor (zero dependencies, zero tokens).
 *
 * Ships inside every generated bundle as `scripts/doctor.mjs` (or `.agents/scripts/doctor.mjs`).
 * It checks that the bundle is internally consistent (manifest and agent tool names belong to the
 * bundle's harness) and that the harness running it is the one the bundle was built for.
 *
 * With `--roles` it also resolves each role's model in layers (ADR 005): `--models` given at invocation,
 * then the project's `.bibman/models.json`, then the bundle. It prints the table, warns about
 * environment variables that override it, and writes it to `.bibman/models.resolved.json` for `/telemetry`.
 *
 * Exit codes: 0 = OK (harness matches or could not be detected), 1 = invalid bundle or harness
 * mismatch (including a role passed with `--roles` that is missing or has no model), 2 = usage or
 * configuration error (including an invalid `.bibman/models.json` or `--models`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUNDLE_MARKER_FILE = 'bibman-bundle.json';
export const VALID_HARNESSES = Object.freeze(['claude', 'antigravity', 'agents']);

/** Tool names each harness understands; a name from another harness means the wrong bundle. */
const CLAUDE_TOOL_NAMES = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'NotebookEdit']);
const ANTIGRAVITY_TOOL_NAMES = new Set(['read_file', 'write_file', 'edit_file', 'run_command']);

/** Models Claude Code's `Agent` tool takes per launch; full model ids are set when the bundle is built. */
export const CLAUDE_LAUNCH_MODELS = Object.freeze(['sonnet', 'opus', 'haiku', 'fable']);
const VALID_TIER_NAMES = Object.freeze(['highTier', 'midTier', 'lowTier', 'readOnly']);
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const ROLE_RE = /^[a-z0-9-]+$/;
/** Project file with per-run model choices, relative to the project folder. */
export const RUN_MODELS_FILE = path.join('.bibman', 'models.json');
/** Resolved table written for `/telemetry`, relative to the project folder. */
export const RESOLVED_MODELS_FILE = path.join('.bibman', 'models.resolved.json');
/** Environment variables that let Claude Code replace subagent models or effort. */
const CLAUDE_MODEL_ENV = Object.freeze(['CLAUDE_CODE_SUBAGENT_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE', 'CLAUDE_CODE_SUBAGENT_EFFORT']);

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
    for (const name of ['guard-core.mjs', 'guard-state.mjs']) {
      if (!has(path.join('scripts', name))) errors.push(`Missing scripts/${name} (imported by the orchestration guard hook).`);
    }
    if (has('plugin.json')) errors.push('Foreign manifest plugin.json (Antigravity) found in a Claude Code bundle.');
    if (has('hooks.json')) errors.push('Foreign file hooks.json (Antigravity) found in a Claude Code bundle.');
  } else if (harness === 'antigravity') {
    if (!has('plugin.json')) errors.push('Missing plugin.json.');
    if (!has('hooks.json')) errors.push('Missing hooks.json (the orchestration guard hook).');
    if (!has(path.join('scripts', 'bibman-hook.mjs'))) errors.push('Missing scripts/bibman-hook.mjs (the orchestration guard hook).');
    for (const name of ['guard-core.mjs', 'guard-state.mjs']) {
      if (!has(path.join('scripts', name))) errors.push(`Missing scripts/${name} (imported by the orchestration guard hook).`);
    }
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
      const forbiddenKeys = harness === 'claude' ? ['mainAgent', 'subagent'] : ['disallowedTools', 'maxTurns', 'effort', 'omitClaudeMd'];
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
 * @typedef {{ tier: string | null, model: string, effort: string | null }} BundleRole
 * @typedef {{ role: string, tier: string | null, model: string, effort: string | null, source: 'invocation' | 'project' | 'bundle', launchModel: string | null }} RoleModelRow
 */

/**
 * The role table the bundle was built with: `roles.json` (tier, model, effort), or the agent files' frontmatter.
 * @param {string} bundleRoot
 * @param {string} harness
 * @returns {Record<string, BundleRole>}
 */
export function readBundleRoles(bundleRoot, harness) {
  /** @type {Record<string, BundleRole>} */
  const out = Object.create(null);
  /** @type {any} */
  let doc = null;
  try {
    doc = JSON.parse(fs.readFileSync(path.join(bundleRoot, 'roles.json'), 'utf8'));
  } catch {
    doc = null;
  }
  if (doc && doc.roles && typeof doc.roles === 'object') {
    for (const [role, r] of Object.entries(doc.roles)) {
      const e = /** @type {any} */ (r);
      if (!e || typeof e.model !== 'string' || !e.model.trim()) continue;
      out[role] = {
        tier: typeof e.tier === 'string' ? e.tier : null,
        model: e.model.trim(),
        effort: typeof e.effort === 'string' ? e.effort : null
      };
    }
    return out;
  }
  if (harness === 'agents') return out;
  const agentsDir = path.join(bundleRoot, 'agents');
  if (!fs.existsSync(agentsDir)) return out;
  for (const file of fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'))) {
    const fm = parseAgentFrontmatter(fs.readFileSync(path.join(agentsDir, file), 'utf8'));
    const model = fm && Object.hasOwn(fm, 'model') ? fm.model : undefined;
    if (typeof model !== 'string' || !model.trim()) continue;
    const effort = fm && Object.hasOwn(fm, 'effort') ? fm.effort : undefined;
    out[file.slice(0, -3)] = { tier: null, model: model.trim(), effort: typeof effort === 'string' && effort ? effort : null };
  }
  return out;
}

/**
 * Parse `--models role=model,role=model`.
 * @param {string} value
 * @returns {{ models: Record<string, string>, errors: string[] }}
 */
export function parseModelsFlag(value) {
  /** @type {Record<string, string>} */
  const models = Object.create(null);
  /** @type {string[]} */
  const errors = [];
  for (const part of String(value).split(',').map((p) => p.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    const role = eq === -1 ? '' : part.slice(0, eq).trim();
    const model = eq === -1 ? '' : part.slice(eq + 1).trim();
    if (!ROLE_RE.test(role) || !MODEL_RE.test(model)) {
      errors.push(`--models: "${part}" must be role=model, for example implementer=opus.`);
      continue;
    }
    models[role] = model;
  }
  if (Object.keys(models).length === 0 && errors.length === 0) errors.push('--models: no role=model pair given.');
  return { models, errors };
}

/**
 * Read the project's `.bibman/models.json`: `{ "schemaVersion": "1.0", "tiers": { "<tier>": "<model>" },
 * "roles": { "<role>": { "model": "<model>" } } }`. Missing file: no config. Fails closed on anything else.
 * @param {string} projectDir
 * @returns {{ config: { tiers: Record<string, string>, roles: Record<string, string> } | null, errors: string[] }}
 */
export function loadRunModels(projectDir) {
  const file = path.join(projectDir, RUN_MODELS_FILE);
  const label = RUN_MODELS_FILE.replace(/\\/g, '/');
  if (!fs.existsSync(file)) return { config: null, errors: [] };
  /** @type {any} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return { config: null, errors: [`${label} is not valid JSON.`] };
  }
  /** @type {string[]} */
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { config: null, errors: [`${label} must be a JSON object.`] };
  for (const key of Object.keys(raw)) {
    if (!['$schema', 'schemaVersion', 'tiers', 'roles'].includes(key)) errors.push(`${label} has unknown key "${key}". Allowed: schemaVersion, tiers, roles.`);
  }
  if (raw.schemaVersion !== '1.0') errors.push(`${label} must have schemaVersion "1.0".`);
  /** @type {Record<string, string>} */
  const tiers = Object.create(null);
  if (raw.tiers !== undefined) {
    if (!raw.tiers || typeof raw.tiers !== 'object' || Array.isArray(raw.tiers)) errors.push(`${label}: "tiers" must be an object.`);
    else {
      for (const [tier, model] of Object.entries(raw.tiers)) {
        if (!VALID_TIER_NAMES.includes(tier)) errors.push(`${label}: unknown tier "${tier}". Expected: ${VALID_TIER_NAMES.join(', ')}.`);
        else if (typeof model !== 'string' || !MODEL_RE.test(model.trim())) errors.push(`${label}: tiers.${tier} must be a model name.`);
        else tiers[tier] = model.trim();
      }
    }
  }
  /** @type {Record<string, string>} */
  const roles = Object.create(null);
  if (raw.roles !== undefined) {
    if (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles)) errors.push(`${label}: "roles" must be an object.`);
    else {
      for (const [role, entry] of Object.entries(raw.roles)) {
        const e = /** @type {any} */ (entry);
        if (!ROLE_RE.test(role)) errors.push(`${label}: "${role}" is not a valid role name.`);
        else if (e && typeof e === 'object' && Object.hasOwn(e, 'effort')) {
          errors.push(`${label}: roles.${role}.effort cannot change per run; set it in bibman.config.json and rebuild the bundle.`);
        } else if (!e || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).some((k) => k !== 'model')) {
          errors.push(`${label}: roles.${role} must be { "model": "<model>" }.`);
        } else if (typeof e.model !== 'string' || !MODEL_RE.test(e.model.trim())) errors.push(`${label}: roles.${role}.model must be a model name.`);
        else roles[role] = e.model.trim();
      }
    }
  }
  return errors.length > 0 ? { config: null, errors } : { config: { tiers, roles }, errors: [] };
}

/**
 * Resolve the model of each role a run declares. The first layer that names a model wins:
 * `--models` (invocation), then `.bibman/models.json` (project: a role, then its tier), then the bundle.
 * `launchModel` is what the coordinator must pass on that role's launches; null means the bundle's own model.
 * @param {{ roles: string[], bundleRoles: Record<string, BundleRole>, runConfig: { tiers: Record<string, string>, roles: Record<string, string> } | null, cliModels: Record<string, string>, harness: string }} opts
 * @returns {{ rows: RoleModelRow[], errors: string[] }}
 */
export function resolveRunModels(opts) {
  /** @type {RoleModelRow[]} */
  const rows = [];
  /** @type {string[]} */
  const errors = [];
  for (const role of Object.keys(opts.cliModels)) {
    if (!opts.roles.includes(role)) errors.push(`--models names "${role}", which is not one of the roles passed with --roles.`);
  }
  if (opts.runConfig) {
    for (const role of Object.keys(opts.runConfig.roles)) {
      if (!Object.hasOwn(opts.bundleRoles, role)) errors.push(`${RUN_MODELS_FILE.replace(/\\/g, '/')} names "${role}", which this bundle does not install.`);
    }
  }
  for (const role of opts.roles) {
    if (!Object.hasOwn(opts.bundleRoles, role)) continue; // validateRoles reports it
    const b = opts.bundleRoles[role];
    let model = b.model;
    /** @type {RoleModelRow['source']} */
    let source = 'bundle';
    const cfg = opts.runConfig;
    if (cfg && b.tier && Object.hasOwn(cfg.tiers, b.tier)) {
      model = cfg.tiers[b.tier];
      source = 'project';
    }
    if (cfg && Object.hasOwn(cfg.roles, role)) {
      model = cfg.roles[role];
      source = 'project';
    }
    if (Object.hasOwn(opts.cliModels, role)) {
      model = opts.cliModels[role];
      source = 'invocation';
    }
    const launchModel = source !== 'bundle' && model !== b.model ? model : null;
    if (launchModel === 'inherit') {
      errors.push(`${role}: "inherit" cannot be set per launch; set it in bibman.config.json and rebuild the bundle.`);
    } else if (launchModel && opts.harness === 'claude' && !CLAUDE_LAUNCH_MODELS.includes(launchModel)) {
      errors.push(
        `${role}: Claude Code launches take only ${CLAUDE_LAUNCH_MODELS.join(', ')}; "${launchModel}" can only be set in bibman.config.json when the bundle is built.`
      );
    }
    rows.push({ role, tier: b.tier, model, effort: b.effort, source, launchModel });
  }
  return { rows, errors };
}

/**
 * Environment variables that can replace the role table without anyone noticing.
 * @param {Record<string, string | undefined>} env
 * @param {string} harness
 * @returns {string[]}
 */
export function environmentWarnings(env, harness) {
  if (harness !== 'claude') return [];
  /** @type {string[]} */
  const out = [];
  const forced = env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE && env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE !== '0';
  const model = env.CLAUDE_CODE_SUBAGENT_MODEL;
  if (model && forced) {
    out.push(`CLAUDE_CODE_SUBAGENT_MODEL=${model} with CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set: every role runs on ${model}, whatever this table says.`);
  } else if (model) {
    out.push(`CLAUDE_CODE_SUBAGENT_MODEL=${model} is set: roles declared "inherit" may run on ${model}, and Claude Code before 2.1.251 lets it replace every role's model.`);
  } else if (forced) {
    out.push('CLAUDE_CODE_SUBAGENT_MODEL_FORCE is set without CLAUDE_CODE_SUBAGENT_MODEL; check the harness settings.');
  }
  if (env.CLAUDE_CODE_SUBAGENT_EFFORT) {
    out.push(`CLAUDE_CODE_SUBAGENT_EFFORT=${env.CLAUDE_CODE_SUBAGENT_EFFORT} is set: roles without their own effort run at that effort.`);
  }
  return out;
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
 * @param {{ env?: Record<string, string | undefined>, harnessFlag?: string, roles?: string[], projectDir?: string, cliModels?: Record<string, string> }} [opts]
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
      configErrors: [],
      warnings: [],
      roleModels: [],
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
      configErrors: [],
      warnings: [],
      roleModels: [],
      notes: []
    };
  }
  const { errors } = validateBundle(bundleRoot, bundleHarness);
  const rolesChecked = opts.roles || [];
  errors.push(...validateRoles(bundleRoot, bundleHarness, rolesChecked));
  const notes = Array.isArray(marker.notes) ? marker.notes.filter((n) => typeof n === 'string') : [];
  const env = opts.env || process.env;
  const detected = detectHarness({ env, bundleRoot, flag: opts.harnessFlag });

  /** @type {string[]} */
  const configErrors = [];
  /** @type {RoleModelRow[]} */
  let roleModels = [];
  /** @type {string[]} */
  let warnings = [];
  if (rolesChecked.length > 0) {
    const projectDir = path.resolve(opts.projectDir || process.cwd());
    const fromBundle = path.relative(path.resolve(bundleRoot), projectDir);
    if (fromBundle === '' || (!fromBundle.startsWith('..') && !path.isAbsolute(fromBundle))) {
      configErrors.push(
        'the project folder is the bundle folder, so .bibman/models.json cannot be read. Run the doctor from the project root without changing directory, or pass --project <project root>.'
      );
    }
    const run = loadRunModels(projectDir);
    configErrors.push(...run.errors);
    const resolved = resolveRunModels({
      roles: rolesChecked,
      bundleRoles: readBundleRoles(bundleRoot, bundleHarness),
      runConfig: run.config,
      cliModels: opts.cliModels || {},
      harness: bundleHarness
    });
    configErrors.push(...resolved.errors);
    // A run that stops on a configuration error launches nothing, so the table gives no launch model.
    roleModels = configErrors.length > 0 ? resolved.rows.map((r) => ({ ...r, launchModel: null })) : resolved.rows;
    warnings = environmentWarnings(env, bundleHarness);
    if (bundleHarness === 'antigravity' && roleModels.some((r) => r.effort)) {
      notes.push('Antigravity has no per-role effort setting: roles run at the harness default effort.');
    }
  }

  let status = 'OK';
  if (configErrors.length > 0) status = 'CONFIG_ERROR';
  else if (errors.length > 0) status = 'INVALID_BUNDLE';
  else if (detected.harness && bundleHarness !== 'agents' && detected.harness !== bundleHarness) status = 'HARNESS_MISMATCH';
  else if (!detected.harness && bundleHarness !== 'agents') status = 'OK_HARNESS_NOT_DETECTED';

  return {
    status,
    bundleHarness,
    runningHarness: detected.harness,
    detectedFrom: detected.detectedFrom,
    rolesChecked,
    roleModels,
    errors,
    configErrors,
    warnings,
    notes
  };
}

/**
 * Write the resolved table for `/telemetry`. Best effort: a failure is returned, never thrown.
 * @param {string} projectDir
 * @param {{ harness: string, rows: RoleModelRow[], now?: Date }} opts
 * @returns {string | null} an error message, or null when written
 */
export function writeResolvedModels(projectDir, opts) {
  try {
    const file = path.join(projectDir, RESOLVED_MODELS_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    /** @type {Record<string, object>} */
    const roles = {};
    for (const r of opts.rows) roles[r.role] = { tier: r.tier, model: r.model, effort: r.effort, source: r.source, launchModel: r.launchModel };
    const doc = { schemaVersion: '1.0', writtenAt: (opts.now || new Date()).toISOString(), harness: opts.harness, roles };
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    return null;
  } catch (e) {
    return `could not write ${RESOLVED_MODELS_FILE.replace(/\\/g, '/')}: ${e instanceof Error ? e.message : String(e)}`;
  }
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
  /** @type {string | undefined} */
  let modelsArg;
  /** @type {string | undefined} */
  let projectArg;
  let endRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') json = true;
    else if (a === '--end-run') endRun = true;
    else if (a === '--harness' || a === '--bundle' || a === '--roles' || a === '--models' || a === '--project') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) {
        process.stderr.write(`[bibman-doctor] CONFIG_ERROR: missing value for ${a}\n`);
        return 2;
      }
      if (a === '--harness') harnessFlag = v;
      else if (a === '--roles') roles = v.split(',').map((r) => r.trim()).filter(Boolean);
      else if (a === '--models') modelsArg = v;
      else if (a === '--project') projectArg = v;
      else bundleArg = v;
      i++;
    } else if (a === '--help' || a === '-h') {
      process.stdout.write(
        'Usage: doctor.mjs [--harness claude|antigravity|agents] [--bundle <dir>] [--roles <role,role>] [--models <role=model,…>] [--project <dir>] [--end-run] [--json]\n'
      );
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
  /** @type {Record<string, string>} */
  let cliModels = {};
  if (modelsArg !== undefined) {
    if (roles.length === 0) {
      process.stderr.write('[bibman-doctor] CONFIG_ERROR: --models needs --roles\n');
      return 2;
    }
    const parsed = parseModelsFlag(modelsArg);
    if (parsed.errors.length > 0) {
      process.stderr.write(parsed.errors.map((e) => `[bibman-doctor] CONFIG_ERROR: ${e}`).join('\n') + '\n');
      return 2;
    }
    cliModels = parsed.models;
  }
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const bundleRoot = path.resolve(bundleArg || path.join(scriptDir, '..'));
  const projectDir = path.resolve(projectArg || process.cwd());
  const result = diagnoseBundle(bundleRoot, { harnessFlag, roles, projectDir, cliModels });
  if ((result.status === 'OK' || result.status === 'OK_HARNESS_NOT_DETECTED') && result.roleModels.length > 0 && result.bundleHarness) {
    const failed = writeResolvedModels(projectDir, { harness: result.bundleHarness, rows: result.roleModels });
    if (failed) result.notes.push(failed);
  }

  if (json) {
    process.stdout.write(JSON.stringify({ schemaVersion: '1.0', ...result }, null, 2) + '\n');
  } else {
    const lines = [
      `Bibman bundle doctor: ${result.status}`,
      `- Bundle built for: ${result.bundleHarness || 'unknown'}`,
      `- Running harness: ${result.runningHarness || 'not detected'} (${result.detectedFrom})`,
      ...(result.rolesChecked && result.rolesChecked.length > 0 ? [`- Roles checked: ${result.rolesChecked.join(', ')}`] : [])
    ];
    if (result.roleModels.length > 0) {
      lines.push('- Role models (first layer that names one wins: --models, .bibman/models.json, bundle):');
      for (const r of result.roleModels) {
        const effort = r.effort ? `, effort ${r.effort}` : '';
        const launch = r.launchModel ? `; launch it with model "${r.launchModel}"` : '';
        lines.push(`  - ${r.role}: ${r.model}${effort} (${r.source}${launch})`);
      }
    }
    for (const e of result.configErrors) lines.push(`- CONFIG_ERROR: ${e}`);
    for (const e of result.errors) lines.push(`- ERROR: ${e}`);
    for (const w of result.warnings) lines.push(`- WARNING: ${w}`);
    for (const n of result.notes) lines.push(`- NOTE: ${n}`);
    if (result.status === 'HARNESS_MISMATCH') {
      lines.push(`- FIX: install the ${result.runningHarness} bundle instead of the ${result.bundleHarness} one.`);
    }
    process.stdout.write(lines.join('\n') + '\n');
  }
  if (result.status === 'CONFIG_ERROR') return 2;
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
