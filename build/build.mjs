#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { BUNDLE_MARKER_FILE, validateBundle, validateBundleEntries } from '../src/doctor/doctor.mjs';

/**
 * @typedef {'highTier' | 'midTier' | 'lowTier' | 'readOnly'} TierName
 * @typedef {{ highTier: string, midTier: string, lowTier: string, readOnly: string }} TierModels
 * @typedef {{ maxSteps?: number, maxNewTokens?: number, maxEstimatedCostUsd?: number, maxOverheadAboveBaselineTokens?: number, maxTotalTokens?: number, maxAvgContextTokens?: number }} RunBudget
 * @typedef {{ skill: string, tier: TierName, access: string, effort?: string, omitProjectInstructions?: boolean, budget?: RunBudget }} RoleSpec
 * @typedef {{ description: string, highTier: string, midTier?: string, lowTier: string, readOnly: string }} PresetSpec
 * @typedef {{
 *   schemaVersion: string,
 *   coordinatorBudget?: RunBudget,
 *   roles: Record<string, RoleSpec>,
 *   presets: Record<string, PresetSpec>
 * }} PresetsCatalog
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');
const DEFAULT_PRESETS_PATH = path.join(SRC_ROOT, 'presets.json');
const DEFAULT_ROLES_PATH = path.join(SRC_ROOT, 'roles.json');
const DIST_ROOT = path.join(REPO_ROOT, 'dist');

const VALID_TARGETS = new Set(['claude', 'open-skills', 'dual', 'antigravity']);
/** Bundle targets for `build.mjs bundle`; each maps to one self-contained harness bundle. */
const VALID_BUNDLE_TARGETS = new Set(['claude', 'antigravity', 'agents']);
const VALID_ACCESS = new Set(['read-only', 'read-only-exec', 'owned-write', 'law-write']);
const VALID_TIERS = new Set(['highTier', 'midTier', 'lowTier', 'readOnly']);
/**
 * Claude Code `maxTurns` from a role's step budget (ADR 005, D2). One turn is one model response, the same unit
 * as a `/telemetry` step (probe of 2026-12-13). A role that reaches its limit stops without a report, so the
 * limit sits well above the budget: twice `maxSteps`, and never under 20, because several budgets come from one or
 * two runs. The budget stays the soft report verdict; this is only the hard stop for a runaway.
 * @param {{ maxSteps?: number } | undefined} budget
 * @returns {number | null}
 */
export function maxTurnsFromBudget(budget) {
  const steps = budget && Number.isInteger(budget.maxSteps) && /** @type {number} */ (budget.maxSteps) > 0 ? /** @type {number} */ (budget.maxSteps) : null;
  return steps ? Math.max(20, steps * 2) : null;
}

/** Reasoning effort a role may declare (ADR 005, E1). Harnesses without the setting ignore it. */
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const CANONICAL_SKILLS = ['orchestrator', 'proofstack', 'security-audit', 'telemetry'];
const VALID_INDIVIDUAL_SKILLS = new Set(CANONICAL_SKILLS);
const VALID_ENGINES = new Set(['node', 'ts', 'rust']);
const PLUGIN_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/** @type {Record<string, readonly string[]>} */
const ANTIGRAVITY_TOOLS_BY_ACCESS = {
  'read-only': ['read_file'],
  'read-only-exec': ['read_file', 'run_command'],
  'owned-write': ['read_file', 'write_file', 'edit_file', 'run_command'],
  'law-write': ['read_file', 'write_file', 'edit_file', 'run_command']
};

/** @type {Record<string, { tools: readonly string[], disallowedTools: readonly string[] }>} */
const CLAUDE_TOOLS_BY_ACCESS = {
  'read-only': { tools: ['Read', 'Grep', 'Glob'], disallowedTools: ['Write', 'Edit', 'NotebookEdit', 'Bash'] },
  'read-only-exec': { tools: ['Read', 'Grep', 'Glob', 'Bash'], disallowedTools: ['Write', 'Edit', 'NotebookEdit'] },
  'owned-write': { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'], disallowedTools: [] },
  'law-write': { tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash'], disallowedTools: [] }
};

class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Read and parse a JSON file, turning I/O and syntax errors into ConfigError.
 * @param {string} filePath
 * @param {string} label
 * @returns {any}
 */
function readJsonConfig(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new ConfigError(`${label} file not found: ${filePath}`);
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Invalid JSON in ${label} file: ${msg}`);
  }
}

/**
 * Load the role catalog (`src/roles.json`) and model presets (`src/presets.json`) as one catalog.
 * A presets file that still carries `roles` (the former combined layout) is accepted on its own.
 * @param {string} [presetsPath]
 * @param {string} [rolesPath]
 * @returns {PresetsCatalog}
 */
export function loadPresets(presetsPath = DEFAULT_PRESETS_PATH, rolesPath = DEFAULT_ROLES_PATH) {
  const presetsRaw = readJsonConfig(presetsPath, 'Presets');
  const rolesRaw = presetsRaw && presetsRaw.roles ? presetsRaw : readJsonConfig(rolesPath, 'Roles');
  if (!presetsRaw || presetsRaw.schemaVersion !== '1.0' || !presetsRaw.presets) {
    throw new ConfigError('Presets file must have schemaVersion "1.0" and "presets".');
  }
  if (!rolesRaw || rolesRaw.schemaVersion !== '1.0' || !rolesRaw.roles) {
    throw new ConfigError('Roles file must have schemaVersion "1.0" and "roles".');
  }
  for (const [name, spec] of Object.entries(rolesRaw.roles)) {
    const r = /** @type {any} */ (spec);
    if (!VALID_ACCESS.has(r.access)) throw new ConfigError(`Role "${name}" has unknown access "${r.access}".`);
    if (!VALID_TIERS.has(r.tier)) throw new ConfigError(`Role "${name}" has unknown tier "${r.tier}".`);
    if (r.effort !== undefined && !VALID_EFFORTS.has(r.effort)) {
      throw new ConfigError(`Role "${name}" has unknown effort "${r.effort}". Expected: ${[...VALID_EFFORTS].join(', ')}.`);
    }
    if (r.omitProjectInstructions !== undefined && typeof r.omitProjectInstructions !== 'boolean') {
      throw new ConfigError(`Role "${name}" omitProjectInstructions must be true or false.`);
    }
  }
  return {
    schemaVersion: '1.0',
    ...(rolesRaw.coordinatorBudget ? { coordinatorBudget: rolesRaw.coordinatorBudget } : {}),
    roles: rolesRaw.roles,
    presets: presetsRaw.presets
  };
}

/**
 * Resolve model tiers from a named preset plus optional per-tier overrides.
 * `midTier` (implementer, reviewer) is optional in presets and falls back to `highTier`,
 * so presets that do not declare it keep their previous behavior.
 * @param {PresetsCatalog} catalog
 * @param {string} presetName
 * @param {Partial<TierModels>} [overrides]
 * @returns {TierModels}
 */
export function resolveModelTiers(catalog, presetName, overrides = {}) {
  const base = Object.hasOwn(catalog.presets, presetName) ? catalog.presets[presetName] : undefined;
  if (!base) {
    const available = Object.keys(catalog.presets).join(', ');
    throw new ConfigError(`Unknown preset "${presetName}". Available: ${available}`);
  }
  const highTier = overrides.highTier && overrides.highTier.trim() ? overrides.highTier.trim() : base.highTier;
  const midTier =
    overrides.midTier && overrides.midTier.trim()
      ? overrides.midTier.trim()
      : base.midTier && base.midTier.trim()
        ? base.midTier.trim()
        : highTier;
  const lowTier = overrides.lowTier && overrides.lowTier.trim() ? overrides.lowTier.trim() : base.lowTier;
  const readOnly = overrides.readOnly && overrides.readOnly.trim() ? overrides.readOnly.trim() : base.readOnly;
  return { highTier, midTier, lowTier, readOnly };
}

/** @typedef {'role' | 'tier' | 'preset'} ModelSource */
/** @typedef {{ preset: string | null, tiers: Partial<TierModels>, roles: Record<string, { model?: string, effort?: string }> }} ProjectConfig */

const TIER_NAMES = /** @type {const} */ (['highTier', 'midTier', 'lowTier', 'readOnly']);

/** @typedef {{ model: string, modelSource: ModelSource, effort?: string }} RoleModel */

/**
 * Load and validate a project model configuration (`bibman.config.json`). Fails closed:
 * unknown keys, presets, tiers, or roles and empty models are configuration errors.
 * @param {string} configPath
 * @param {PresetsCatalog} catalog
 * @returns {ProjectConfig}
 */
export function loadProjectConfig(configPath, catalog) {
  const raw = readJsonConfig(path.resolve(configPath), 'Project config');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('Project config must be a JSON object.');
  }
  for (const key of Object.keys(raw)) {
    if (!['$schema', 'schemaVersion', 'preset', 'tiers', 'roles'].includes(key)) {
      throw new ConfigError(`Project config has unknown key "${key}". Allowed: schemaVersion, preset, tiers, roles.`);
    }
  }
  if (raw.schemaVersion !== '1.0') {
    throw new ConfigError('Project config must have schemaVersion "1.0".');
  }
  /** @type {string | null} */
  let preset = null;
  if (raw.preset !== undefined) {
    if (typeof raw.preset !== 'string' || !Object.hasOwn(catalog.presets, raw.preset)) {
      throw new ConfigError(`Project config preset "${String(raw.preset)}" is unknown. Available: ${Object.keys(catalog.presets).join(', ')}`);
    }
    preset = raw.preset;
  }
  /** @type {Partial<TierModels>} */
  const tiers = {};
  if (raw.tiers !== undefined) {
    if (!raw.tiers || typeof raw.tiers !== 'object' || Array.isArray(raw.tiers)) {
      throw new ConfigError('Project config "tiers" must be an object.');
    }
    for (const [tier, model] of Object.entries(raw.tiers)) {
      if (!VALID_TIERS.has(tier)) {
        throw new ConfigError(`Project config has unknown tier "${tier}". Expected: ${TIER_NAMES.join(', ')}.`);
      }
      if (typeof model !== 'string' || !model.trim()) {
        throw new ConfigError(`Project config tiers.${tier} must be a non-empty model id.`);
      }
      tiers[/** @type {keyof TierModels} */ (tier)] = model.trim();
    }
  }
  /** @type {Record<string, { model?: string, effort?: string }>} */
  const roles = Object.create(null);
  if (raw.roles !== undefined) {
    if (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles)) {
      throw new ConfigError('Project config "roles" must be an object.');
    }
    for (const [role, entry] of Object.entries(raw.roles)) {
      if (!Object.hasOwn(catalog.roles, role)) {
        throw new ConfigError(`Project config has unknown role "${role}". Expected: ${Object.keys(catalog.roles).join(', ')}.`);
      }
      const e = /** @type {any} */ (entry);
      if (
        !e ||
        typeof e !== 'object' ||
        Array.isArray(e) ||
        Object.keys(e).length === 0 ||
        Object.keys(e).some((k) => k !== 'model' && k !== 'effort')
      ) {
        throw new ConfigError(`Project config roles.${role} must be { "model": "<id>", "effort": "<level>" } with at least one of the two.`);
      }
      /** @type {{ model?: string, effort?: string }} */
      const out = {};
      if (e.model !== undefined) {
        if (typeof e.model !== 'string' || !e.model.trim()) {
          throw new ConfigError(`Project config roles.${role}.model must be a non-empty model id.`);
        }
        out.model = e.model.trim();
      }
      if (e.effort !== undefined) {
        if (typeof e.effort !== 'string' || !VALID_EFFORTS.has(e.effort)) {
          throw new ConfigError(`Project config roles.${role}.effort must be one of ${[...VALID_EFFORTS].join(', ')}.`);
        }
        out.effort = e.effort;
      }
      roles[role] = out;
    }
  }
  return { preset, tiers, roles };
}

/**
 * Resolve tiers and the final model and effort of every role.
 * Model precedence, highest first: `roles.<role>.model` in the project config; the tier set by a CLI flag
 * (`--high-model`…) or by `tiers` in the project config (flags win); the preset; for `midTier`
 * missing from the preset, whatever `highTier` resolved to.
 * Effort: `roles.<role>.effort` in the project config, then the role catalog; none means the session's effort.
 * @param {PresetsCatalog} catalog
 * @param {string} presetName
 * @param {{ config?: ProjectConfig | null, cliTiers?: Partial<TierModels> }} [opts]
 * @returns {{ tiers: TierModels, tierSources: Record<string, ModelSource>, roleModels: Record<string, RoleModel> }}
 */
export function resolveRoleModels(catalog, presetName, opts = {}) {
  const config = opts.config || null;
  /** @type {Partial<TierModels>} */
  const explicit = { ...(config ? config.tiers : {}) };
  for (const tier of TIER_NAMES) {
    const v = opts.cliTiers && Object.hasOwn(opts.cliTiers, tier) ? opts.cliTiers[tier] : undefined;
    if (v && v.trim()) Object.assign(explicit, { [tier]: v.trim() });
  }
  const tiers = resolveModelTiers(catalog, presetName, explicit);
  const base = Object.hasOwn(catalog.presets, presetName) ? catalog.presets[presetName] : undefined;
  /** @type {Record<string, ModelSource>} */
  const tierSources = {};
  for (const tier of TIER_NAMES) tierSources[tier] = Object.hasOwn(explicit, tier) ? 'tier' : 'preset';
  if (!explicit.midTier && !(base && base.midTier && base.midTier.trim())) {
    tierSources.midTier = tierSources.highTier;
  }
  /** @type {Record<string, RoleModel>} */
  const roleModels = Object.create(null);
  for (const [roleName, spec] of Object.entries(catalog.roles)) {
    const own = config && Object.hasOwn(config.roles, roleName) ? config.roles[roleName] : null;
    /** @type {RoleModel} */
    let entry;
    if (own && own.model) {
      entry = { model: own.model, modelSource: 'role' };
    } else {
      const tierModel = Object.hasOwn(tiers, spec.tier) ? tiers[spec.tier] : 'inherit';
      const source = Object.hasOwn(tierSources, spec.tier) ? tierSources[spec.tier] : 'preset';
      entry = { model: tierModel, modelSource: source };
    }
    const effort = own && own.effort ? own.effort : typeof spec.effort === 'string' ? spec.effort : null;
    if (effort) entry.effort = effort;
    roleModels[roleName] = entry;
  }
  return { tiers, tierSources, roleModels };
}

/**
 * Split an agent markdown file into YAML frontmatter lines, body lines, and EOL.
 * @param {string} markdownContent
 * @returns {{ eol: string, frontmatter: string[], body: string[] }}
 */
function splitAgentFrontmatter(markdownContent) {
  const eol = markdownContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = markdownContent.split(/\r?\n/);
  if (lines[0] !== '---') {
    throw new ConfigError('Agent file does not start with YAML frontmatter (---).');
  }
  const endIdx = lines.indexOf('---', 1);
  if (endIdx === -1) {
    throw new ConfigError('Agent file has unclosed YAML frontmatter.');
  }
  return {
    eol,
    frontmatter: lines.slice(1, endIdx),
    body: lines.slice(endIdx + 1)
  };
}

/**
 * Rewrite only the `model:` field inside YAML frontmatter of an agent markdown file.
 * @param {string} markdownContent
 * @param {string} newModel
 * @returns {string}
 */
export function rewriteAgentFrontmatterModel(markdownContent, newModel) {
  if (!newModel || !newModel.trim()) {
    throw new ConfigError('Replacement model identifier cannot be empty.');
  }
  const { eol, frontmatter, body } = splitAgentFrontmatter(markdownContent);
  let replaced = false;
  for (let i = 0; i < frontmatter.length; i++) {
    if (/^model:\s*/.test(frontmatter[i])) {
      frontmatter[i] = `model: ${newModel.trim()}`;
      replaced = true;
      break;
    }
  }
  if (!replaced) {
    throw new ConfigError('Agent frontmatter is missing a "model:" field.');
  }
  return ['---', ...frontmatter, '---', ...body].join(eol);
}

/**
 * Rewrite agent YAML frontmatter tool lists and Claude-only keys into Antigravity's native subagent schema.
 * @param {string} markdownContent
 * @param {string} access
 * @returns {string}
 */
export function rewriteAgentFrontmatterForAntigravity(markdownContent, access) {
  if (!Object.prototype.hasOwnProperty.call(ANTIGRAVITY_TOOLS_BY_ACCESS, access)) {
    throw new ConfigError(`Unknown agent access level "${access}".`);
  }
  const nativeTools = ANTIGRAVITY_TOOLS_BY_ACCESS[access];
  const { eol, frontmatter, body } = splitAgentFrontmatter(markdownContent);

  /** @type {string[]} */
  const filtered = [];
  let skipIndentedList = false;

  for (const line of frontmatter) {
    if (skipIndentedList && /^\s+/.test(line)) {
      continue;
    }
    skipIndentedList = false;

    if (/^(tools|disallowedTools):\s*$/.test(line)) {
      skipIndentedList = true;
      continue;
    }
    if (/^(tools|disallowedTools|maxTurns|mainAgent|subagent):/.test(line)) {
      continue;
    }
    filtered.push(line);
  }

  const antigravityFields = [
    'tools:',
    ...nativeTools.map((tool) => `  - ${tool}`),
    'mainAgent: false',
    'subagent: true'
  ];

  return ['---', ...filtered, ...antigravityFields, '---', ...body].join(eol);
}

/**
 * Render a neutral role definition (`src/roles/<role>.md`) as a harness-specific agent file.
 * The neutral frontmatter carries `name`, `description`, `access` and `tier`; it must not declare `tools`,
 * `disallowedTools`, `model`, `effort` or `maxTurns`, which are derived here (`maxTurns` from the role's budget).
 * When `expected` is given, the frontmatter `access` and `tier` must match the role catalog.
 * @param {string} neutralMarkdown
 * `omitProjectInstructions` (ADR 005, E2) skips the project's instruction file (Claude Code `omitClaudeMd`) for roles
 * whose brief carries everything they need.
 * @param {{ harness: 'claude' | 'antigravity', model: string, effort?: string | null, maxTurns?: number | null, omitProjectInstructions?: boolean, expected?: { access: string, tier: string } }} opts
 * @returns {string}
 */
export function renderRoleAgent(neutralMarkdown, opts) {
  const { eol, frontmatter, body } = splitAgentFrontmatter(neutralMarkdown);
  /** @type {Record<string, string>} */
  const fields = Object.create(null);
  for (const line of frontmatter) {
    if (/^\s/.test(line) || !line.trim()) {
      throw new ConfigError('Neutral role frontmatter must be flat "key: value" lines.');
    }
    const idx = line.indexOf(':');
    if (idx === -1) throw new ConfigError(`Invalid neutral role frontmatter line: "${line}"`);
    const key = line.slice(0, idx).trim();
    if (['tools', 'disallowedTools', 'model', 'effort', 'maxTurns', 'mainAgent', 'subagent'].includes(key)) {
      throw new ConfigError(`Neutral role frontmatter must not declare "${key}"; the build derives it.`);
    }
    fields[key] = line.slice(idx + 1).trim();
  }
  for (const key of ['name', 'description', 'access', 'tier']) {
    if (!fields[key]) throw new ConfigError(`Neutral role frontmatter is missing "${key}".`);
  }
  if (!VALID_ACCESS.has(fields.access)) throw new ConfigError(`Unknown agent access level "${fields.access}".`);
  if (!VALID_TIERS.has(fields.tier)) throw new ConfigError(`Unknown tier "${fields.tier}".`);
  if (opts.expected && (opts.expected.access !== fields.access || opts.expected.tier !== fields.tier)) {
    throw new ConfigError(
      `Role "${fields.name}" frontmatter (access=${fields.access}, tier=${fields.tier}) does not match the role catalog (access=${opts.expected.access}, tier=${opts.expected.tier}).`
    );
  }
  if (!opts.model || !opts.model.trim()) throw new ConfigError('Agent model cannot be empty.');

  const out = [`name: ${fields.name}`, `description: ${fields.description}`, `model: ${opts.model.trim()}`];
  if (opts.harness === 'claude') {
    const spec = Object.hasOwn(CLAUDE_TOOLS_BY_ACCESS, fields.access) ? CLAUDE_TOOLS_BY_ACCESS[fields.access] : null;
    if (!spec) throw new ConfigError(`Unknown agent access level "${fields.access}".`);
    out.push('tools:', ...spec.tools.map((t) => `  - ${t}`));
    if (spec.disallowedTools.length > 0) {
      out.push('disallowedTools:', ...spec.disallowedTools.map((t) => `  - ${t}`));
    }
    if (opts.maxTurns) out.push(`maxTurns: ${opts.maxTurns}`);
    if (opts.effort) {
      if (!VALID_EFFORTS.has(opts.effort)) throw new ConfigError(`Unknown effort "${opts.effort}".`);
      out.push(`effort: ${opts.effort}`);
    }
    if (opts.omitProjectInstructions) out.push('omitClaudeMd: true');
  } else if (opts.harness === 'antigravity') {
    const agyTools = Object.hasOwn(ANTIGRAVITY_TOOLS_BY_ACCESS, fields.access)
      ? ANTIGRAVITY_TOOLS_BY_ACCESS[fields.access]
      : null;
    if (!agyTools) throw new ConfigError(`Unknown agent access level "${fields.access}".`);
    out.push('tools:', ...agyTools.map((t) => `  - ${t}`));
    out.push('mainAgent: false', 'subagent: true');
  } else {
    throw new ConfigError(`Unknown agent harness "${String(opts.harness)}".`);
  }
  return ['---', ...out, '---', ...body].join(eol);
}

/**
 * Rewrite canonical `skills/proofstack/scripts/gate.mjs` references in markdown files
 * for a target layout and gate engine command.
 * @param {string} markdownContent
 * @param {string} gateCommand
 * @returns {string}
 */
export function rewriteGateCommand(markdownContent, gateCommand) {
  if (!gateCommand || !gateCommand.trim()) {
    throw new ConfigError('Replacement gate command cannot be empty.');
  }
  const trimmed = gateCommand.trim();
  const gatePath = trimmed.startsWith('node ') ? trimmed.slice(5).trim() : trimmed;
  return markdownContent.replace(
    /node skills\/proofstack\/scripts\/gate\.mjs|skills\/proofstack\/scripts\/gate\.mjs/g,
    (match) => (match.startsWith('node ') ? trimmed : gatePath)
  );
}

/**
 * Rewrite canonical `skills/<skill>/scripts/<script>.mjs` references (other than `gate.mjs`)
 * for a target skills root (`.claude/skills`, `.agents/skills`, or `skills`).
 * @param {string} markdownContent
 * @param {string} skillRootRel
 * @returns {string}
 */
export function rewriteSkillScriptPaths(markdownContent, skillRootRel) {
  if (!skillRootRel || !skillRootRel.trim()) {
    throw new ConfigError('Target skill root path cannot be empty.');
  }
  const cleanRoot = skillRootRel.trim().replace(/\/+$/, '');
  if (cleanRoot === 'skills') {
    return markdownContent;
  }
  return markdownContent.replace(
    /(?<![./a-zA-Z0-9_-])(node\s+)?skills\/(?!proofstack\/scripts\/gate\.mjs\b)([a-z0-9-]+)\/scripts\/([a-z0-9-]+\.mjs)/g,
    (_full, nodePrefix, skillName, scriptName) => `${nodePrefix || ''}${cleanRoot}/${skillName}/scripts/${scriptName}`
  );
}

/**
 * Parse `--skills` option supporting `all`, single skill names, or comma-separated lists.
 * @param {string} skillsOpt
 * @returns {string[]}
 */
export function parseSelectedSkills(skillsOpt) {
  const raw = (skillsOpt || '').trim();
  if (!raw) {
    throw new ConfigError(`Invalid --skills "${skillsOpt}". Expected: all, ${CANONICAL_SKILLS.join(', ')}.`);
  }
  if (raw === 'all') {
    return [...CANONICAL_SKILLS];
  }
  const tokens = raw.split(',').map((s) => s.trim());
  if (tokens.some((t) => !t || !VALID_INDIVIDUAL_SKILLS.has(t))) {
    throw new ConfigError(
      `Invalid --skills "${skillsOpt}". Expected: all or comma-separated list of ${CANONICAL_SKILLS.join(', ')}.`
    );
  }
  return Array.from(new Set(tokens));
}

/**
 * Idempotently ensure a line entry (such as `.proofstack/`) is present in `.gitignore` text.
 * @param {string} existingContent
 * @param {string} [entry]
 * @returns {{ content: string, changed: boolean }}
 */
export function ensureGitignoreEntry(existingContent, entry = '.proofstack/') {
  const normalizedTarget = entry.trim().replace(/\/+$/, '');
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  for (const line of lines) {
    const clean = line.trim().replace(/\/+$/, '');
    if (clean === normalizedTarget) {
      return { content: existingContent, changed: false };
    }
  }
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  let prefix = existingContent;
  if (prefix.length > 0 && !prefix.endsWith('\n') && !prefix.endsWith('\r')) {
    prefix += eol;
  }
  return {
    content: prefix + entry + eol,
    changed: true
  };
}

/**
 * Build portable `.agents/roles.json` manifest for Open Agent Skills runners.
 * @param {{
 *   catalog: PresetsCatalog,
 *   skills: string[],
 *   engine: string,
 *   preset: string,
 *   tiers: TierModels,
 *   gateCommand: string | null,
 *   roleModels?: Record<string, RoleModel>,
 *   skillRootRel?: string
 * }} opts
 * @returns {object}
 */
export function buildRolesManifest(opts) {
  const skillRoot = (opts.skillRootRel || '.agents/skills').replace(/\/+$/, '');
  const skillSet = new Set(opts.skills);
  /** @type {Record<string, object>} */
  const roles = Object.create(null);

  for (const [roleName, spec] of Object.entries(opts.catalog.roles)) {
    if (!skillSet.has(spec.skill)) continue;
    const resolved = opts.roleModels && Object.hasOwn(opts.roleModels, roleName) ? opts.roleModels[roleName] : null;
    const model = resolved ? resolved.model : Object.hasOwn(opts.tiers, spec.tier) ? opts.tiers[spec.tier] : 'inherit';
    roles[roleName] = {
      skill: spec.skill,
      tier: spec.tier,
      model,
      ...(resolved ? { modelSource: resolved.modelSource } : {}),
      ...(resolved && resolved.effort ? { effort: resolved.effort } : !resolved && spec.effort ? { effort: spec.effort } : {}),
      access: spec.access,
      skillEntry: `${skillRoot}/${spec.skill}/SKILL.md`,
      ...(spec.budget ? { budget: spec.budget } : {})
    };
  }

  return {
    schemaVersion: '1.0',
    preset: opts.preset,
    tiers: opts.tiers,
    ...(opts.catalog.coordinatorBudget ? { coordinatorBudget: opts.catalog.coordinatorBudget } : {}),
    skills: opts.skills,
    gateEngine: {
      type: opts.engine,
      command: opts.gateCommand
    },
    roles
  };
}

/** @param {unknown} value @returns {boolean} */
function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/** @param {unknown} value @returns {boolean} */
function isValidHttpUrl(value) {
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validate a plugin manifest object without mutating it or performing I/O.
 * @param {unknown} manifest
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validatePluginManifest(manifest) {
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, errors: ['Manifest must be a non-null JSON object.'] };
  }
  const m = /** @type {Record<string, unknown>} */ (manifest);
  /** @type {string[]} */
  const errors = [];

  if (typeof m.name !== 'string' || !PLUGIN_NAME_RE.test(m.name)) {
    errors.push('Manifest "name" must be a non-empty lowercase kebab-case string.');
  }
  if (!isNonEmptyString(m.description)) {
    errors.push('Manifest "description" must be a non-empty string.');
  }
  if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) {
    errors.push('Manifest "version" must be a valid SemVer 2.0.0 string.');
  }

  for (const field of ['displayName', 'license']) {
    if (Object.hasOwn(m, field) && m[field] !== undefined && !isNonEmptyString(m[field])) {
      errors.push(`Manifest "${field}" must be a non-empty string when provided.`);
    }
  }
  if (m.logo !== undefined) {
    const logo = m.logo;
    const validLogo =
      typeof logo === 'string' &&
      logo.trim() === logo &&
      logo.length > 0 &&
      !logo.startsWith('/') &&
      !logo.includes('\\') &&
      !/^[a-zA-Z]:/.test(logo) &&
      !logo.split('/').includes('..');
    if (!validLogo) {
      errors.push('Manifest "logo" must be a safe relative path without traversal or leading/trailing whitespace.');
    }
  }
  if (m.author !== undefined) {
    if (m.author === null || typeof m.author !== 'object' || Array.isArray(m.author)) {
      errors.push('Manifest "author" must be an object.');
    } else {
      const author = /** @type {Record<string, unknown>} */ (m.author);
      if (!isNonEmptyString(author.name)) {
        errors.push('Manifest "author.name" must be a non-empty string.');
      }
      if (author.url !== undefined && !isValidHttpUrl(author.url)) {
        errors.push('Manifest "author.url" must be a valid http or https URL.');
      }
    }
  }
  for (const field of ['homepage', 'repository']) {
    if (Object.hasOwn(m, field) && m[field] !== undefined && !isValidHttpUrl(m[field])) {
      errors.push(`Manifest "${field}" must be a valid http or https URL.`);
    }
  }
  if (m.suggestedPrompts !== undefined) {
    if (
      !Array.isArray(m.suggestedPrompts) ||
      m.suggestedPrompts.length === 0 ||
      !m.suggestedPrompts.every(isNonEmptyString)
    ) {
      errors.push('Manifest "suggestedPrompts" must be a non-empty array of non-empty strings.');
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Parse CLI arguments supporting `--key val`, `--key=val`, and boolean switches.
 * @param {string[]} args
 * @param {Set<string>} booleanFlags
 * @returns {Record<string, string>}
 */
function parseArgs(args, booleanFlags) {
  /** @type {Record<string, string>} */
  const flags = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      throw new ConfigError(`Unexpected positional argument "${token}".`);
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    if (booleanFlags.has(key)) {
      flags[key] = 'true';
      continue;
    }
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new ConfigError(`Missing value for flag --${key}`);
    }
    flags[key] = next;
    i++;
  }
  return flags;
}

/**
 * @param {string} srcDir
 * @param {string} dstDir
 * @param {boolean} dryRun
 * @param {string[]} plannedFiles
 */
function copyDirTree(srcDir, dstDir, dryRun, plannedFiles) {
  if (!fs.existsSync(srcDir)) {
    throw new ConfigError(`Source skill directory missing: ${srcDir}`);
  }
  collectFilesRelative(srcDir, dstDir, plannedFiles);
  if (!dryRun) {
    fs.mkdirSync(path.dirname(dstDir), { recursive: true });
    fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
  }
}

/**
 * @param {string} srcDir
 * @param {string} dstDir
 * @param {string[]} out
 */
function collectFilesRelative(srcDir, dstDir, out) {
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const s = path.join(srcDir, entry.name);
    const d = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      collectFilesRelative(s, d, out);
    } else {
      out.push(d);
    }
  }
}

/**
 * @param {string} engine
 * @param {string} skillRootRel
 * @returns {string}
 */
function resolveGateCommand(engine, skillRootRel) {
  if (engine === 'node') return `node ${skillRootRel}/proofstack/scripts/gate.mjs`;
  if (engine === 'ts') return `node ${skillRootRel}/proofstack/scripts/gate.ts`;
  return 'proofstack-gate';
}

/**
 * @param {string[]} args
 * @returns {number}
 */
function cmdListPresets(args) {
  const flags = parseArgs(args, new Set(['json']));
  const catalog = loadPresets();
  if (flags.json === 'true') {
    process.stdout.write(JSON.stringify(catalog, null, 2) + '\n');
  } else {
    for (const [name, p] of Object.entries(catalog.presets)) {
      process.stdout.write(
        `${name}: high=${p.highTier}, mid=${p.midTier || p.highTier}, low=${p.lowTier}, readOnly=${p.readOnly} — ${p.description}\n`
      );
    }
  }
  return 0;
}

/**
 * Install selected skills into a target skills root and rewrite gate/script paths.
 * @param {{
 *   selectedSkills: string[],
 *   dstSkillsRoot: string,
 *   skillRootRel: string,
 *   engine: string,
 *   gateCommand: string,
 *   dryRun: boolean,
 *   writtenAbsPaths: string[]
 * }} opts
 */
function installSkillsInto({
  selectedSkills,
  dstSkillsRoot,
  skillRootRel,
  engine,
  gateCommand,
  dryRun,
  writtenAbsPaths
}) {
  for (const skillName of selectedSkills) {
    const srcSkill = path.join(SRC_ROOT, 'skills', skillName);
    const dstSkill = path.join(dstSkillsRoot, skillName);
    /** @type {string[]} */
    const skillFiles = [];
    copyDirTree(srcSkill, dstSkill, dryRun, skillFiles);
    writtenAbsPaths.push(...skillFiles);

    if (!dryRun) {
      for (const absFile of skillFiles) {
        if (!absFile.endsWith('.md')) continue;
        const raw = fs.readFileSync(absFile, 'utf8');
        let rewritten = raw;
        if (rewritten.includes('skills/proofstack/scripts/gate.mjs')) {
          rewritten = rewriteGateCommand(rewritten, gateCommand);
        }
        rewritten = rewriteSkillScriptPaths(rewritten, skillRootRel);
        if (rewritten !== raw) {
          fs.writeFileSync(absFile, rewritten, 'utf8');
        }
      }
    }

    if (skillName === 'proofstack' && engine === 'ts') {
      const srcTs = path.join(REPO_ROOT, 'engines', 'ts', 'gate.ts');
      const dstTs = path.join(dstSkill, 'scripts', 'gate.ts');
      writtenAbsPaths.push(dstTs);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dstTs), { recursive: true });
        fs.copyFileSync(srcTs, dstTs);
      }
    }
  }
}

/**
 * Install role agent markdown files into a target agents root with rewritten model and script commands.
 * @param {{
 *   catalog: PresetsCatalog,
 *   selectedSkillSet: Set<string>,
 *   dstAgentsRoot: string,
 *   skillRootRel: string,
 *   tiers: TierModels,
 *   roleModels?: Record<string, RoleModel>,
 *   gateCommand: string,
 *   agentFormat?: 'claude' | 'antigravity',
 *   dryRun: boolean,
 *   writtenAbsPaths: string[],
 *   agentContents?: Map<string, string>
 * }} opts
 */
function installAgentsInto({
  catalog,
  selectedSkillSet,
  dstAgentsRoot,
  skillRootRel,
  tiers,
  roleModels,
  gateCommand,
  agentFormat = 'claude',
  dryRun,
  writtenAbsPaths,
  agentContents
}) {
  for (const [roleName, spec] of Object.entries(catalog.roles)) {
    if (!selectedSkillSet.has(spec.skill)) continue;
    const srcAgent = path.join(SRC_ROOT, 'roles', `${roleName}.md`);
    const dstAgent = path.join(dstAgentsRoot, `${roleName}.md`);
    const rawAgent = fs.readFileSync(srcAgent, 'utf8');
    const tierModel =
      roleModels && Object.hasOwn(roleModels, roleName)
        ? roleModels[roleName].model
        : Object.hasOwn(tiers, spec.tier)
          ? tiers[spec.tier]
          : 'inherit';
    const effort =
      roleModels && Object.hasOwn(roleModels, roleName) && roleModels[roleName].effort
        ? roleModels[roleName].effort
        : typeof spec.effort === 'string'
          ? spec.effort
          : null;
    let rewritten = renderRoleAgent(rawAgent, {
      harness: agentFormat,
      model: tierModel,
      effort,
      maxTurns: maxTurnsFromBudget(spec.budget),
      omitProjectInstructions: spec.omitProjectInstructions === true,
      expected: { access: spec.access, tier: spec.tier }
    });
    rewritten = rewriteGateCommand(rewritten, gateCommand);
    rewritten = rewriteSkillScriptPaths(rewritten, skillRootRel);
    writtenAbsPaths.push(dstAgent);
    if (agentContents) agentContents.set(dstAgent, rewritten);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dstAgent), { recursive: true });
      fs.writeFileSync(dstAgent, rewritten, 'utf8');
    }
  }
}

/**
 * @param {string[]} args
 * @returns {number}
 */
function cmdInstall(args) {
  const flags = parseArgs(args, new Set(['json', 'dry-run', 'no-gitignore']));
  const destRaw = flags.dest;
  if (!destRaw || !destRaw.trim()) {
    throw new ConfigError('install requires --dest <path>.');
  }
  const target = flags.target || 'claude';
  if (!VALID_TARGETS.has(target)) {
    throw new ConfigError(`Invalid --target "${target}". Expected: claude, open-skills, dual, antigravity.`);
  }
  return runInstall(flags, path.resolve(destRaw), target, target);
}

/**
 * Validate the bundle a dry run plans to write, without touching the disk.
 * `has(rel)` is true when a planned path equals `rel` or lies under it.
 * @param {string} bundleRoot
 * @param {string} harness
 * @param {string[]} plannedAbsPaths
 * @param {Map<string, string>} agentContents rendered agent files keyed by absolute path
 * @returns {{ errors: string[], agentsChecked: number }}
 */
export function validatePlannedBundle(bundleRoot, harness, plannedAbsPaths, agentContents) {
  const norm = (/** @type {string} */ p) => p.split(path.sep).join('/').replace(/\/+$/, '');
  const planned = plannedAbsPaths.map((p) => norm(path.relative(bundleRoot, p)));
  const has = (/** @type {string} */ rel) => {
    const r = norm(rel);
    return planned.some((p) => p === r || p.startsWith(r + '/'));
  };
  /** @type {Array<{ file: string, content: string }>} */
  const agents = [];
  for (const [abs, content] of agentContents) {
    const rel = norm(path.relative(bundleRoot, abs));
    if (/^agents\/[^/]+\.md$/.test(rel)) agents.push({ file: rel.slice('agents/'.length), content });
  }
  return validateBundleEntries(harness, has, agents);
}

/**
 * @param {string} harness
 * @param {string[]} errors
 */
function throwIfBundleInvalid(harness, errors) {
  if (errors.length > 0) {
    throw new ConfigError(`Bundle ${harness} failed validation: ${errors.join(' ')}`);
  }
}

/**
 * Replace each skill's harness-neutral `references/harness-notes.md` with the notes for this bundle's harness
 * (`src/harness-notes/<harness>/<skill>.md`), so the shared `SKILL.md` stays harness-neutral. The `.agents/`
 * bundle keeps the neutral copy, since it can run in several harnesses.
 * @param {{ bundleRoot: string, harness: 'claude' | 'antigravity' | 'agents', selectedSkills: string[], dryRun: boolean, writtenAbsPaths: string[] }} opts
 */
function writeHarnessNotes({ bundleRoot, harness, selectedSkills, dryRun, writtenAbsPaths }) {
  if (harness === 'agents') return;
  for (const skill of selectedSkills) {
    const src = path.join(SRC_ROOT, 'harness-notes', harness, `${skill}.md`);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(bundleRoot, 'skills', skill, 'references', 'harness-notes.md');
    if (!writtenAbsPaths.includes(dst)) writtenAbsPaths.push(dst);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
  }
}

/**
 * `hooks/hooks.json` of the Claude Code bundle: one PreToolUse hook over agent launches, edits and shell commands.
 * The hook only acts while an orchestration run is active in the session.
 */
export const CLAUDE_HOOKS_CONFIG = Object.freeze({
  description: 'Bibman orchestration guard: during an orchestration run, launches only the roles the preflight declared on the models of the run table, keeps implementer and worker-lite edits inside their owned files, and blocks coordinator edits outside .bibman/ and git or gh typed by the coordinator (ADR 003, ADR 005).',
  hooks: {
    PreToolUse: [
      {
        matcher: 'Agent|Task|Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell',
        hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/scripts/bibman-hook.mjs"', timeout: 10 }]
      }
    ]
  }
});

/**
 * `hooks.json` at the root of the Antigravity bundle: one PreToolUse hook over subagent launches, edits and
 * shell commands. Runs with the plugin folder as cwd and only acts while an orchestration run is active.
 */
export const ANTIGRAVITY_HOOKS_CONFIG = Object.freeze({
  'bibman-guard': {
    PreToolUse: [
      {
        matcher: 'invoke_subagent|edit_file|write_file|run_command',
        hooks: [{ type: 'command', command: 'node ./scripts/bibman-hook.mjs', timeout: 10 }]
      }
    ]
  }
});

/** Modules each harness hook imports, copied next to it in `scripts/`. */
const GUARD_MODULES = ['guard-core.mjs', 'guard-state.mjs'];

/**
 * Write the harness marker and the doctor script into a bundle, then validate it.
 * The build fails (exit 2) when a bundle carries another harness's manifest or tool names.
 * A dry run validates the planned file set instead and writes nothing.
 * @param {{ bundleRoot: string, harness: 'claude' | 'antigravity' | 'agents', dryRun: boolean, writtenAbsPaths: string[], agentContents?: Map<string, string> }} opts
 */
function writeBundleGuards({ bundleRoot, harness, dryRun, writtenAbsPaths, agentContents = new Map() }) {
  const manifest = readJsonConfig(path.join(SRC_ROOT, 'manifests', 'claude.plugin.json'), 'Claude plugin manifest');
  /** @type {string[]} */
  const notes = [];
  if (harness === 'antigravity') {
    notes.push('maxTurns is not enforced: Antigravity agents have no equivalent field, so subagent turn caps from src/roles are not applied.');
  }
  const marker = {
    schemaVersion: '1.0',
    harness,
    name: manifest.name,
    version: manifest.version,
    doctor: 'node scripts/doctor.mjs',
    notes
  };
  const markerPath = path.join(bundleRoot, BUNDLE_MARKER_FILE);
  const doctorPath = path.join(bundleRoot, 'scripts', 'doctor.mjs');
  writtenAbsPaths.push(markerPath, doctorPath);
  // Plugin bundles (Claude Code and Antigravity) ship a PreToolUse guard hook backed by the shared guard core (ADR 003, ADR 005).
  const hookConfigPath = harness === 'claude' ? path.join(bundleRoot, 'hooks', 'hooks.json') : path.join(bundleRoot, 'hooks.json');
  const hookScriptPath = path.join(bundleRoot, 'scripts', 'bibman-hook.mjs');
  const guardModules = GUARD_MODULES.map((name) => path.join(bundleRoot, 'scripts', name));
  const hasHook = harness === 'claude' || harness === 'antigravity';
  if (hasHook) writtenAbsPaths.push(hookConfigPath, hookScriptPath, ...guardModules);
  if (dryRun) {
    throwIfBundleInvalid(harness, validatePlannedBundle(bundleRoot, harness, writtenAbsPaths, agentContents).errors);
    return;
  }
  fs.mkdirSync(path.dirname(doctorPath), { recursive: true });
  fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2) + '\n', 'utf8');
  fs.copyFileSync(path.join(SRC_ROOT, 'doctor', 'doctor.mjs'), doctorPath);
  if (hasHook) {
    fs.mkdirSync(path.dirname(hookConfigPath), { recursive: true });
    const hookConfig = harness === 'claude' ? CLAUDE_HOOKS_CONFIG : ANTIGRAVITY_HOOKS_CONFIG;
    const hookSource = harness === 'claude' ? 'claude-hook.mjs' : 'antigravity-hook.mjs';
    fs.writeFileSync(hookConfigPath, JSON.stringify(hookConfig, null, 2) + '\n', 'utf8');
    fs.copyFileSync(path.join(SRC_ROOT, 'hooks', hookSource), hookScriptPath);
    for (const [i, name] of GUARD_MODULES.entries()) fs.copyFileSync(path.join(SRC_ROOT, 'hooks', name), guardModules[i]);
  }
  const { errors } = validateBundle(bundleRoot, harness);
  throwIfBundleInvalid(harness, errors);
}

/** @type {Record<string, string>} */
const BUNDLE_LAYOUTS = { claude: 'claude-plugin', antigravity: 'antigravity', agents: 'agents-bundle' };

/**
 * Build one self-contained harness bundle into `dist/<target>/` (or `--out`).
 * An existing non-empty output folder is replaced only when it is inside the repository's `dist/`.
 * @param {string[]} args
 * @returns {number}
 */
function cmdBundle(args) {
  const flags = parseArgs(args, new Set(['json', 'dry-run']));
  const bundleTarget = flags.target;
  if (!bundleTarget || !VALID_BUNDLE_TARGETS.has(bundleTarget)) {
    throw new ConfigError(`bundle requires --target claude|antigravity|agents (received "${bundleTarget || ''}").`);
  }
  const out = path.resolve(flags.out || path.join(DIST_ROOT, bundleTarget));
  const dryRun = flags['dry-run'] === 'true';
  if (fs.existsSync(out) && fs.readdirSync(out).length > 0) {
    const relToDist = path.relative(DIST_ROOT, out);
    const insideDist = relToDist && !relToDist.startsWith('..') && !path.isAbsolute(relToDist);
    if (!insideDist) {
      throw new ConfigError(`Output folder is not empty and is outside dist/: ${out}`);
    }
    if (!dryRun) fs.rmSync(out, { recursive: true, force: true });
  }
  const layout = Object.hasOwn(BUNDLE_LAYOUTS, bundleTarget) ? BUNDLE_LAYOUTS[bundleTarget] : null;
  if (!layout) throw new ConfigError(`Unknown bundle target "${bundleTarget}".`);
  return runInstall({ ...flags, 'no-gitignore': 'true' }, out, layout, bundleTarget);
}

/**
 * Write skills, agents, and manifests for one install layout.
 * @param {Record<string, string>} flags
 * @param {string} dest
 * @param {string} target layout: claude | open-skills | dual | antigravity | claude-plugin | agents-bundle
 * @param {string} displayTarget target name reported back to the caller
 * @returns {number}
 */
function runInstall(flags, dest, target, displayTarget) {
  const skillsOpt = flags.skills || 'all';
  const defaultPreset = target === 'antigravity' ? 'antigravity' : 'default';
  const engine = flags.engine || 'node';
  const dryRun = flags['dry-run'] === 'true';
  /** @type {Map<string, string>} */
  const agentContents = new Map();
  const updateGitignore = flags['no-gitignore'] !== 'true';
  const jsonOut = flags.json === 'true';

  const selectedSkills = parseSelectedSkills(skillsOpt);
  if (!VALID_ENGINES.has(engine)) {
    throw new ConfigError(`Invalid --engine "${engine}". Expected: node, ts, rust.`);
  }

  const catalog = loadPresets();
  const config = flags.config ? loadProjectConfig(flags.config, catalog) : null;
  const preset = flags.preset || (config && config.preset) || defaultPreset;
  const { tiers, roleModels } = resolveRoleModels(catalog, preset, {
    config,
    cliTiers: {
      highTier: flags['high-model'],
      midTier: flags['mid-model'],
      lowTier: flags['low-model'],
      readOnly: flags['readonly-model']
    }
  });

  const selectedSkillSet = new Set(selectedSkills);
  /** @type {string[]} */
  const writtenAbsPaths = [];

  const installClaude = target === 'claude' || target === 'dual';
  const installOpenSkills = target === 'open-skills' || target === 'dual' || target === 'agents-bundle';
  const installAntigravity = target === 'antigravity';
  const installClaudePlugin = target === 'claude-plugin';
  const isBundle = installAntigravity || installClaudePlugin || target === 'agents-bundle';

  if (installClaudePlugin) {
    const manifestData = readJsonConfig(path.join(SRC_ROOT, 'manifests', 'claude.plugin.json'), 'Claude plugin manifest');
    const manifestCheck = validatePluginManifest(manifestData);
    if (!manifestCheck.valid) {
      throw new ConfigError(`Invalid plugin manifest: ${manifestCheck.errors.join('; ')}`);
    }
    const pluginGateCmd = resolveGateCommand(engine, 'skills');
    installSkillsInto({
      selectedSkills,
      dstSkillsRoot: path.join(dest, 'skills'),
      skillRootRel: 'skills',
      engine,
      gateCommand: pluginGateCmd,
      dryRun,
      writtenAbsPaths
    });
    installAgentsInto({
      catalog,
      selectedSkillSet,
      dstAgentsRoot: path.join(dest, 'agents'),
      skillRootRel: 'skills',
      tiers,
      roleModels,
      gateCommand: pluginGateCmd,
      dryRun,
      writtenAbsPaths,
      agentContents
    });
    const dstManifest = path.join(dest, '.claude-plugin', 'plugin.json');
    writtenAbsPaths.push(dstManifest);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(dstManifest), { recursive: true });
      fs.writeFileSync(dstManifest, JSON.stringify(manifestData, null, 2) + '\n', 'utf8');
    }

    // The bundle is its own marketplace (ADR 001, D1-a): `/plugin marketplace add <folder>` then install.
    const marketplace = readJsonConfig(path.join(SRC_ROOT, 'manifests', 'claude.marketplace.json'), 'Claude marketplace manifest');
    if (!Array.isArray(marketplace.plugins) || marketplace.plugins.length !== 1) {
      throw new ConfigError('Claude marketplace manifest must list exactly one plugin.');
    }
    marketplace.plugins[0] = { ...marketplace.plugins[0], name: manifestData.name, version: manifestData.version };
    const dstMarketplace = path.join(dest, '.claude-plugin', 'marketplace.json');
    writtenAbsPaths.push(dstMarketplace);
    if (!dryRun) {
      fs.writeFileSync(dstMarketplace, JSON.stringify(marketplace, null, 2) + '\n', 'utf8');
    }
  }

  if (installClaude) {
    const claudeGateCmd = resolveGateCommand(engine, '.claude/skills');
    installSkillsInto({
      selectedSkills,
      dstSkillsRoot: path.join(dest, '.claude', 'skills'),
      skillRootRel: '.claude/skills',
      engine,
      gateCommand: claudeGateCmd,
      dryRun,
      writtenAbsPaths
    });
    installAgentsInto({
      catalog,
      selectedSkillSet,
      dstAgentsRoot: path.join(dest, '.claude', 'agents'),
      skillRootRel: '.claude/skills',
      tiers,
      roleModels,
      gateCommand: claudeGateCmd,
      dryRun,
      writtenAbsPaths,
      agentContents
    });
  }

  if (installOpenSkills) {
    const openGateCmd = resolveGateCommand(engine, '.agents/skills');
    installSkillsInto({
      selectedSkills,
      dstSkillsRoot: path.join(dest, '.agents', 'skills'),
      skillRootRel: '.agents/skills',
      engine,
      gateCommand: openGateCmd,
      dryRun,
      writtenAbsPaths
    });

    const rolesManifest = buildRolesManifest({
      catalog,
      skills: selectedSkills,
      engine,
      preset,
      tiers,
      roleModels,
      gateCommand: selectedSkillSet.has('proofstack') ? openGateCmd : null
    });
    const rolesPath = path.join(dest, '.agents', 'roles.json');
    writtenAbsPaths.push(rolesPath);
    if (!dryRun) {
      fs.mkdirSync(path.dirname(rolesPath), { recursive: true });
      fs.writeFileSync(rolesPath, JSON.stringify(rolesManifest, null, 2) + '\n', 'utf8');
    }
  }

  if (installAntigravity) {
    const srcManifest = path.join(SRC_ROOT, 'manifests', 'antigravity.plugin.json');
    const dstManifest = path.join(dest, 'plugin.json');
    const manifestData = JSON.parse(fs.readFileSync(srcManifest, 'utf8'));
    manifestData.logo = 'assets/logo.png';
    const manifestCheck = validatePluginManifest(manifestData);
    if (!manifestCheck.valid) {
      throw new ConfigError(`Invalid plugin manifest: ${manifestCheck.errors.join('; ')}`);
    }

    const agyGateCmd = resolveGateCommand(engine, 'skills');
    installSkillsInto({
      selectedSkills,
      dstSkillsRoot: path.join(dest, 'skills'),
      skillRootRel: 'skills',
      engine,
      gateCommand: agyGateCmd,
      dryRun,
      writtenAbsPaths
    });
    installAgentsInto({
      catalog,
      selectedSkillSet,
      dstAgentsRoot: path.join(dest, 'agents'),
      skillRootRel: 'skills',
      tiers,
      roleModels,
      gateCommand: agyGateCmd,
      agentFormat: 'antigravity',
      dryRun,
      writtenAbsPaths,
      agentContents
    });

    writtenAbsPaths.push(dstManifest);
    if (!dryRun) {
      fs.mkdirSync(dest, { recursive: true });
      fs.writeFileSync(dstManifest, JSON.stringify(manifestData, null, 2) + '\n', 'utf8');
    }

    for (const [srcRel, dstRel] of [
      ['README.md', 'README.md'],
      ['LICENSE', 'LICENSE'],
      [path.join('assets', 'logo-dark.png'), path.join('assets', 'logo.png')]
    ]) {
      const srcFile = path.join(REPO_ROOT, srcRel);
      const dstFile = path.join(dest, dstRel);
      writtenAbsPaths.push(dstFile);
      if (!dryRun) {
        fs.mkdirSync(path.dirname(dstFile), { recursive: true });
        fs.copyFileSync(srcFile, dstFile);
      }
    }
  }

  if (installClaudePlugin || target === 'agents-bundle') {
    // The agents bundle is extracted at a project root, so its docs live under .agents/ and never
    // overwrite the project's own README or LICENSE.
    const docsDir = target === 'agents-bundle' ? path.join(dest, '.agents', 'bibman-orchestrator') : dest;
    for (const name of ['README.md', 'LICENSE']) {
      const dstFile = path.join(docsDir, name);
      writtenAbsPaths.push(dstFile);
      if (!dryRun) {
        fs.mkdirSync(docsDir, { recursive: true });
        fs.copyFileSync(path.join(REPO_ROOT, name), dstFile);
      }
    }
  }

  if (isBundle) {
    const harness = installClaudePlugin ? 'claude' : installAntigravity ? 'antigravity' : 'agents';
    const bundleRoot = harness === 'agents' ? path.join(dest, '.agents') : dest;
    writeHarnessNotes({ bundleRoot, harness, selectedSkills, dryRun, writtenAbsPaths });
    if (harness !== 'agents') {
      // The resolved role table (tier, model, effort, budget) the doctor and telemetry read at run time (ADR 005).
      const pluginGate = resolveGateCommand(engine, 'skills');
      const manifest = buildRolesManifest({
        catalog,
        skills: selectedSkills,
        engine,
        preset,
        tiers,
        roleModels,
        skillRootRel: 'skills',
        gateCommand: selectedSkillSet.has('proofstack') ? pluginGate : null
      });
      const rolesPath = path.join(bundleRoot, 'roles.json');
      writtenAbsPaths.push(rolesPath);
      if (!dryRun) fs.writeFileSync(rolesPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    }
    writeBundleGuards({ bundleRoot, harness, dryRun, writtenAbsPaths, agentContents });
  }

  let gitignoreUpdated = false;
  if (updateGitignore && !isBundle && selectedSkillSet.has('proofstack')) {
    const gitignorePath = path.join(dest, '.gitignore');
    const current = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
    const next = ensureGitignoreEntry(current, '.proofstack/');
    gitignoreUpdated = next.changed;
    if (next.changed) {
      writtenAbsPaths.push(gitignorePath);
      if (!dryRun) {
        fs.mkdirSync(dest, { recursive: true });
        fs.writeFileSync(gitignorePath, next.content, 'utf8');
      }
    }
  }

  const relFiles = Array.from(
    new Set(writtenAbsPaths.map((p) => path.relative(dest, p).replace(/\\/g, '/')))
  ).sort();

  const result = {
    schemaVersion: '1.0',
    status: dryRun ? 'DRY_RUN' : 'INSTALLED',
    dest,
    target: displayTarget,
    skills: selectedSkills,
    preset,
    tiers,
    roleModels,
    ...(config ? { config: path.resolve(flags.config) } : {}),
    engine,
    gitignoreUpdated,
    filesCount: relFiles.length,
    files: relFiles
  };

  if (jsonOut) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(
      `[bibman-build] ${result.status} target=${displayTarget} preset=${preset} engine=${engine} files=${relFiles.length} dest=${dest}\n`
    );
  }
  return 0;
}

function printUsage() {
  process.stdout.write(
    [
      'Bibman Orchestrator build: harness bundles and project installs from the neutral src/',
      '',
      'Usage:',
      '  build.mjs list-presets [--json]',
      '  build.mjs bundle --target claude|antigravity|agents [--out <dir>] [--skills ...] [--preset <name>] [model overrides] [--engine node|ts|rust] [--dry-run] [--json]',
      '  build.mjs install --dest <dir> [--target claude|open-skills|dual|antigravity] [--skills all|proofstack|orchestrator|security-audit|telemetry|<csv>]',
      '                      [--preset <name>] [--config <bibman.config.json>] [--high-model <id>] [--mid-model <id>] [--low-model <id>] [--readonly-model <id>]',
      '                      [--engine node|ts|rust] [--no-gitignore] [--dry-run] [--json]',
      ''
    ].join('\n')
  );
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  const [subcommand, ...rest] = argv;
  try {
    if (!subcommand || subcommand === '--help' || subcommand === '-h') {
      printUsage();
      return subcommand ? 0 : 2;
    }
    if (subcommand === 'list-presets') return cmdListPresets(rest);
    if (subcommand === 'install') return cmdInstall(rest);
    if (subcommand === 'bundle') return cmdBundle(rest);
    throw new ConfigError(`Unknown subcommand "${subcommand}". Run with --help for usage.`);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[bibman-build] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[bibman-build] INTERNAL_ERROR: ${msg}\n`);
    return 2;
  }
}

/**
 * @returns {boolean}
 */
function isExecutedDirectly() {
  if (!process.argv[1]) return false;
  try {
    const entryHref = pathToFileURL(fs.realpathSync(process.argv[1])).href;
    return entryHref === import.meta.url;
  } catch {
    return pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isExecutedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
