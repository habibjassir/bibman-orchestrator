#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {'highTier' | 'midTier' | 'lowTier' | 'readOnly'} TierName
 * @typedef {{ highTier: string, midTier: string, lowTier: string, readOnly: string }} TierModels
 * @typedef {{ maxSteps?: number, maxTotalTokens?: number, maxAvgContextTokens?: number }} RunBudget
 * @typedef {{ skill: string, tier: TierName, access: string, budget?: RunBudget }} RoleSpec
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
const DEFAULT_PRESETS_PATH = path.join(__dirname, 'presets.json');

const VALID_TARGETS = new Set(['claude', 'open-skills', 'dual', 'antigravity']);
const CANONICAL_SKILLS = ['orchestrator', 'proofstack', 'security-audit', 'telemetry'];
const VALID_INDIVIDUAL_SKILLS = new Set(CANONICAL_SKILLS);
const VALID_ENGINES = new Set(['node', 'ts', 'rust']);
const PLUGIN_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;

/** @type {Record<string, readonly string[]>} */
const ANTIGRAVITY_TOOLS_BY_ACCESS = {
  'read-only': ['read_file', 'run_command'],
  'read-only-exec': ['read_file', 'run_command'],
  'owned-write': ['read_file', 'write_file', 'edit_file', 'run_command'],
  'law-write': ['read_file', 'write_file', 'edit_file', 'run_command']
};

class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Load and validate presets catalog JSON.
 * @param {string} [presetsPath]
 * @returns {PresetsCatalog}
 */
export function loadPresets(presetsPath = DEFAULT_PRESETS_PATH) {
  if (!fs.existsSync(presetsPath)) {
    throw new ConfigError(`Presets file not found: ${presetsPath}`);
  }
  /** @type {any} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(presetsPath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Invalid JSON in presets file: ${msg}`);
  }
  if (!raw || raw.schemaVersion !== '1.0' || !raw.presets || !raw.roles) {
    throw new ConfigError('Presets file must have schemaVersion "1.0", "roles", and "presets".');
  }
  return raw;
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
 *   gateCommand: string | null
 * }} opts
 * @returns {object}
 */
export function buildRolesManifest(opts) {
  const skillSet = new Set(opts.skills);
  /** @type {Record<string, object>} */
  const roles = Object.create(null);

  for (const [roleName, spec] of Object.entries(opts.catalog.roles)) {
    if (!skillSet.has(spec.skill)) continue;
    const model = Object.hasOwn(opts.tiers, spec.tier) ? opts.tiers[spec.tier] : 'inherit';
    roles[roleName] = {
      skill: spec.skill,
      tier: spec.tier,
      model,
      access: spec.access,
      skillEntry: `.agents/skills/${spec.skill}/SKILL.md`,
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
    const srcSkill = path.join(REPO_ROOT, 'skills', skillName);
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
 *   gateCommand: string,
 *   agentFormat?: 'claude' | 'antigravity',
 *   dryRun: boolean,
 *   writtenAbsPaths: string[]
 * }} opts
 */
function installAgentsInto({
  catalog,
  selectedSkillSet,
  dstAgentsRoot,
  skillRootRel,
  tiers,
  gateCommand,
  agentFormat = 'claude',
  dryRun,
  writtenAbsPaths
}) {
  for (const [roleName, spec] of Object.entries(catalog.roles)) {
    if (!selectedSkillSet.has(spec.skill)) continue;
    const srcAgent = path.join(REPO_ROOT, 'agents', `${roleName}.md`);
    const dstAgent = path.join(dstAgentsRoot, `${roleName}.md`);
    const rawAgent = fs.readFileSync(srcAgent, 'utf8');
    const tierModel = Object.hasOwn(tiers, spec.tier) ? tiers[spec.tier] : 'inherit';
    let rewritten = rewriteAgentFrontmatterModel(rawAgent, tierModel);
    if (agentFormat === 'antigravity') {
      rewritten = rewriteAgentFrontmatterForAntigravity(rewritten, spec.access);
    }
    rewritten = rewriteGateCommand(rewritten, gateCommand);
    rewritten = rewriteSkillScriptPaths(rewritten, skillRootRel);
    writtenAbsPaths.push(dstAgent);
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
  const dest = path.resolve(destRaw);
  const target = flags.target || 'claude';
  const skillsOpt = flags.skills || 'all';
  const defaultPreset = target === 'antigravity' ? 'antigravity' : 'default';
  const preset = flags.preset || defaultPreset;
  const engine = flags.engine || 'node';
  const dryRun = flags['dry-run'] === 'true';
  const updateGitignore = flags['no-gitignore'] !== 'true';
  const jsonOut = flags.json === 'true';

  if (!VALID_TARGETS.has(target)) {
    throw new ConfigError(`Invalid --target "${target}". Expected: claude, open-skills, dual, antigravity.`);
  }
  const selectedSkills = parseSelectedSkills(skillsOpt);
  if (!VALID_ENGINES.has(engine)) {
    throw new ConfigError(`Invalid --engine "${engine}". Expected: node, ts, rust.`);
  }

  const catalog = loadPresets();
  const tiers = resolveModelTiers(catalog, preset, {
    highTier: flags['high-model'],
    midTier: flags['mid-model'],
    lowTier: flags['low-model'],
    readOnly: flags['readonly-model']
  });

  const selectedSkillSet = new Set(selectedSkills);
  /** @type {string[]} */
  const writtenAbsPaths = [];

  const installClaude = target === 'claude' || target === 'dual';
  const installOpenSkills = target === 'open-skills' || target === 'dual';
  const installAntigravity = target === 'antigravity';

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
      gateCommand: claudeGateCmd,
      dryRun,
      writtenAbsPaths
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
    const srcManifest = path.join(REPO_ROOT, 'plugin.json');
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
      gateCommand: agyGateCmd,
      agentFormat: 'antigravity',
      dryRun,
      writtenAbsPaths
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

  let gitignoreUpdated = false;
  if (updateGitignore && !installAntigravity && selectedSkillSet.has('proofstack')) {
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
    target,
    skills: selectedSkills,
    preset,
    tiers,
    engine,
    gitignoreUpdated,
    filesCount: relFiles.length,
    files: relFiles
  };

  if (jsonOut) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(
      `[proofstack-installer] ${result.status} target=${target} preset=${preset} engine=${engine} files=${relFiles.length} dest=${dest}\n`
    );
  }
  return 0;
}

function printUsage() {
  process.stdout.write(
    [
      'Proofstack & Orchestrator Portable Multi-Provider Installer',
      '',
      'Usage:',
      '  install.mjs list-presets [--json]',
      '  install.mjs install --dest <dir> [--target claude|open-skills|dual|antigravity] [--skills all|proofstack|orchestrator|security-audit|telemetry|<csv>]',
      '                      [--preset <name>] [--high-model <id>] [--mid-model <id>] [--low-model <id>] [--readonly-model <id>]',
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
    throw new ConfigError(`Unknown subcommand "${subcommand}". Run with --help for usage.`);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[proofstack-installer] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[proofstack-installer] INTERNAL_ERROR: ${msg}\n`);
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
