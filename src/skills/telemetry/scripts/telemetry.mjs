#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {'highTier' | 'midTier' | 'lowTier' | 'readOnly'} TierName
 * @typedef {{
 *   inputTokens: number,
 *   cacheReadTokens: number,
 *   cacheWriteTokens: number,
 *   outputTokens: number,
 *   thinkingTokens: number,
 *   totalTokens: number
 * }} TokenUsage
 * @typedef {{
 *   skill: string,
 *   tier: TierName,
 *   access: string,
 *   declaredModel: string,
 *   modelSource: string,
 *   inheritsSessionModel: boolean,
 *   source: string,
 *   budget?: RunBudget | null
 * }} DeclaredRoleModel
 * @typedef {{ maxSteps?: number, maxTotalTokens?: number, maxAvgContextTokens?: number }} RunBudget
 * @typedef {{
 *   workspace: string,
 *   preset: string | null,
 *   source: string,
 *   coordinatorHighTier: {
 *     declaredModel: string,
 *     inheritsSessionModel: boolean,
 *     source: string,
 *     budget?: RunBudget | null
 *   },
 *   roles: Record<string, DeclaredRoleModel>
 * }} DeclaredModelsConfig
 * @typedef {{
 *   agentType: string,
 *   roleLabel: string | null,
 *   requestedModel: string | null,
 *   agentId?: string | null,
 *   observedModels: string[],
 *   transcriptPath: string | null,
 *   steps: number,
 *   usage: TokenUsage
 * }} ObservedSubagentRun
 * @typedef {{
 *   transcriptsAnalyzed: string[],
 *   harnessesDetected: string[],
 *   coordinator: {
 *     observedModels: string[],
 *     steps: number,
 *     usage: TokenUsage
 *   },
 *   subagents: ObservedSubagentRun[],
 *   failedLaunches: Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'no-transcript' }>,
 *   totals: {
 *     coordinatorTokens: number,
 *     subagentTokens: number,
 *     grandTotalTokens: number,
 *     newTokens: number,
 *     cacheReadTokens: number,
 *     cacheHitRatePct: number,
 *     delegatedTokenSharePct: number
 *   }
 * }} ObservedTranscriptTree
 */

/** Model label Claude Code writes on harness-generated messages; never a real model. */
const SYNTHETIC_MODEL = '<synthetic>';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// In the repository this is src/ (src/skills/telemetry/scripts → src); in an installed bundle it is the bundle root.
const SRC_ROOT_CANDIDATE = path.resolve(__dirname, '..', '..', '..');

/** @type {Record<string, { skill: string, tier: TierName, access: string }>} */
const DEFAULT_ROLE_SPECS = {
  explorer: { skill: 'orchestrator', tier: 'readOnly', access: 'read-only' },
  implementer: { skill: 'orchestrator', tier: 'midTier', access: 'owned-write' },
  reviewer: { skill: 'orchestrator', tier: 'midTier', access: 'read-only-exec' },
  verifier: { skill: 'orchestrator', tier: 'readOnly', access: 'read-only-exec' },
  lawgiver: { skill: 'proofstack', tier: 'highTier', access: 'law-write' },
  'worker-lite': { skill: 'proofstack', tier: 'lowTier', access: 'owned-write' },
  'formal-auditor': { skill: 'proofstack', tier: 'highTier', access: 'read-only-exec' },
  'security-scout': { skill: 'security-audit', tier: 'readOnly', access: 'read-only' },
  'security-auditor': { skill: 'security-audit', tier: 'highTier', access: 'read-only-exec' }
};

/** @type {Record<string, { highTier: string, midTier?: string, lowTier: string, readOnly: string }>} */
const BUILTIN_PRESETS = {
  default: { highTier: 'inherit', midTier: 'sonnet', lowTier: 'haiku', readOnly: 'sonnet' },
  antigravity: { highTier: 'inherit', lowTier: 'flash', readOnly: 'flash_lite' },
  'gemini-cli': { highTier: 'gemini-2.5-pro', lowTier: 'gemini-2.5-flash', readOnly: 'gemini-2.5-flash-lite' },
  'tiered-strict': { highTier: 'opus', midTier: 'sonnet', lowTier: 'haiku', readOnly: 'sonnet' },
  openai: { highTier: 'gpt-4.1', lowTier: 'gpt-4.1-mini', readOnly: 'gpt-4.1-mini' },
  'local-oss': { highTier: 'qwen2.5-coder:32b', lowTier: 'qwen2.5-coder:7b', readOnly: 'qwen2.5-coder:14b' },
  'open-weights': { highTier: 'deepseek-r1:32b', lowTier: 'deepseek-coder-v2:16b', readOnly: 'qwen2.5-coder:14b' },
  abstract: { highTier: 'high-tier', lowTier: 'low-tier', readOnly: 'read-only' }
};

export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Redact OS user home paths (`C:\Users\<user>`, `/Users/<user>`, `/home/<user>`) into `<HOME>`.
 * @param {string} inputPath
 * @param {string} [homeDir]
 * @returns {string}
 */
export function redactHomePath(inputPath, homeDir = os.homedir()) {
  if (!inputPath) return inputPath;
  let norm = String(inputPath).replace(/\\/g, '/');
  const normHome = homeDir ? String(homeDir).replace(/\\/g, '/').replace(/\/+$/, '') : '';

  if (normHome.length > 1) {
    const isWinDrive = /^[a-zA-Z]:\//.test(normHome) || /^[a-zA-Z]:\//.test(norm);
    if (isWinDrive) {
      const lowerNorm = norm.toLowerCase();
      const lowerHome = normHome.toLowerCase();
      if (lowerNorm === lowerHome) {
        norm = '<HOME>';
      } else if (lowerNorm.startsWith(lowerHome + '/')) {
        norm = '<HOME>' + norm.slice(normHome.length);
      }
    } else if (norm === normHome) {
      norm = '<HOME>';
    } else if (norm.startsWith(normHome + '/')) {
      norm = '<HOME>' + norm.slice(normHome.length);
    }
  }

  norm = norm.replace(/^[a-zA-Z]:\/[Uu]sers\/[^/\s"']+(?=\/|$)/, '<HOME>');
  norm = norm.replace(/^\/Users\/[^/\s"']+(?=\/|$)/, '<HOME>');
  norm = norm.replace(/^\/home\/[^/\s"']+(?=\/|$)/, '<HOME>');
  return norm;
}

/**
 * Format a path either redacted (default) or normalized raw (`--raw-paths`).
 * @param {string} targetPath
 * @param {{ redact?: boolean, homeDir?: string }} [opts]
 * @returns {string}
 */
function formatPath(targetPath, opts = {}) {
  const redact = opts.redact !== false;
  if (!redact) return String(targetPath).replace(/\\/g, '/');
  return redactHomePath(targetPath, opts.homeDir || os.homedir());
}

/**
 * Deterministic zero-dependency lexical token estimator calibrated for Markdown, code, and JSON.
 * @param {string} text
 * @returns {{ bytes: number, chars: number, estimatedTokens: number }}
 */
export function estimateTokensFromText(text) {
  if (!text || text.length === 0) {
    return { bytes: 0, chars: 0, estimatedTokens: 0 };
  }
  const bytes = Buffer.byteLength(text, 'utf8');
  const chars = text.length;
  const cjkRe = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const tokenRe =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}_]+|\d+|([^\s\p{L}\d_])\1*/gu;

  let estimatedTokens = 0;
  for (const match of text.matchAll(tokenRe)) {
    const chunk = match[0];
    if (cjkRe.test(chunk)) {
      estimatedTokens += 1;
    } else if (/^[\p{L}_]+$/u.test(chunk)) {
      estimatedTokens += Math.max(1, Math.ceil(chunk.length / 4));
    } else if (/^\d+$/.test(chunk)) {
      estimatedTokens += Math.max(1, Math.ceil(chunk.length / 3));
    } else {
      estimatedTokens += Math.max(1, Math.ceil(chunk.length / 3));
    }
  }

  return { bytes, chars, estimatedTokens };
}

/**
 * Split YAML frontmatter (`--- ... ---`) from markdown body and extract basic scalar keys.
 * @param {string} markdown
 * @returns {{ hasFrontmatter: boolean, frontmatterText: string, bodyText: string, fields: Record<string, string> }}
 */
export function splitMarkdownFrontmatter(markdown) {
  const lines = markdown.split(/\r?\n/);
  if (lines[0] !== '---') {
    return { hasFrontmatter: false, frontmatterText: '', bodyText: markdown, fields: {} };
  }
  const endIdx = lines.indexOf('---', 1);
  if (endIdx === -1) {
    return { hasFrontmatter: false, frontmatterText: '', bodyText: markdown, fields: {} };
  }
  const fmLines = lines.slice(1, endIdx);
  /** @type {Record<string, string>} */
  const fields = {};
  for (const line of fmLines) {
    const m = /^([a-zA-Z0-9_-]+):\s*(.+)$/.exec(line);
    if (m) {
      fields[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
    }
  }
  return {
    hasFrontmatter: true,
    frontmatterText: fmLines.join('\n'),
    bodyText: lines.slice(endIdx + 1).join('\n'),
    fields
  };
}

/**
 * Recursively list files under a directory sorted lexicographically.
 * @param {string} dir
 * @returns {string[]}
 */
function walkFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  /** @type {string[]} */
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results.sort();
}

/**
 * Round percentage to 3 decimal places.
 * @param {number} part
 * @param {number} whole
 * @returns {number}
 */
function pct(part, whole) {
  if (!whole || whole <= 0) return 0;
  return Math.round((part / whole) * 100000) / 1000;
}

/**
 * Analyze offline progressive-disclosure token overhead (L0..L4) across installed/repo skills and agents.
 * @param {string} workspaceDir
 * `measured` is false when no skill or agent file was found in the workspace or in `pluginDirs`:
 * the layers then read 0 because nothing was inspected, not because the overhead is zero.
 * @param {{ contextWindow?: number, redact?: boolean, homeDir?: string, pluginDirs?: string[] }} [opts]
 */
export function analyzeOfflineOverhead(workspaceDir, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${formatPath(absWs, opts)}`);
  }
  const contextWindow = opts.contextWindow === undefined ? 200000 : opts.contextWindow;
  if (!Number.isInteger(contextWindow) || contextWindow <= 0) {
    throw new ConfigError(`--context-window must be a positive integer (received "${String(contextWindow)}").`);
  }

  /**
   * @returns {{ filesCount: number, bytes: number, estimatedTokens: number, contextWindowPct: number, items: Array<{ path: string, bytes: number, estimatedTokens: number }> }}
   */
  const makeLayer = () => ({
    filesCount: 0,
    bytes: 0,
    estimatedTokens: 0,
    contextWindowPct: 0,
    items: []
  });

  const layers = {
    L0_catalogFrontmatter: makeLayer(),
    L1_skillBodies: makeLayer(),
    L2_onDemandReferences: makeLayer(),
    L3_subagentPrompts: makeLayer(),
    L4_gateArtifacts: makeLayer()
  };

  /** @type {{ filesCount: number, bytes: number, items: Array<{ path: string, bytes: number }> }} */
  const zeroTokenScripts = { filesCount: 0, bytes: 0, items: [] };

  /**
   * @param {ReturnType<typeof makeLayer>} layer
   * @param {string} relPath
   * @param {string} text
   */
  const recordLayerItem = (layer, relPath, text) => {
    const est = estimateTokensFromText(text);
    layer.filesCount += 1;
    layer.bytes += est.bytes;
    layer.estimatedTokens += est.estimatedTokens;
    layer.items.push({
      path: relPath,
      bytes: est.bytes,
      estimatedTokens: est.estimatedTokens
    });
  };

  /** @type {Set<string>} */
  const seenFiles = new Set();

  const pluginRoots = (opts.pluginDirs || []).map((dir) => {
    const abs = path.resolve(dir);
    if (!fs.existsSync(abs)) {
      throw new ConfigError(`Plugin directory does not exist: ${formatPath(abs, opts)}`);
    }
    return abs;
  });
  /** @type {Array<{ base: string, prefix: string }>} */
  const scanRoots = [
    { base: absWs, prefix: '' },
    ...pluginRoots.map((abs) => ({ base: abs, prefix: `plugin:${path.basename(abs)}/` }))
  ];

  for (const { base, prefix } of scanRoots) {
    for (const relSkillsRoot of ['skills', 'src/skills', '.claude/skills', '.agents/skills']) {
      const skillsRoot = path.join(base, relSkillsRoot);
      if (!fs.existsSync(skillsRoot)) continue;

      for (const file of walkFiles(skillsRoot)) {
        const realKey = path.normalize(file);
        if (seenFiles.has(realKey)) continue;
        seenFiles.add(realKey);

        const relToWs = prefix + path.relative(base, file).replace(/\\/g, '/');
        const relToSkills = path.relative(skillsRoot, file).replace(/\\/g, '/');
        const segments = relToSkills.split('/');

        if (segments.length === 2 && segments[1] === 'SKILL.md') {
          const raw = fs.readFileSync(file, 'utf8');
          const parsed = splitMarkdownFrontmatter(raw);
          const catalogText = [
            parsed.fields.name ? `name: ${parsed.fields.name}` : '',
            parsed.fields.description ? `description: ${parsed.fields.description}` : ''
          ]
            .filter(Boolean)
            .join('\n');
          recordLayerItem(layers.L0_catalogFrontmatter, `${relToWs}#frontmatter`, catalogText || parsed.frontmatterText);
          recordLayerItem(layers.L1_skillBodies, `${relToWs}#body`, parsed.bodyText);
        } else if (segments.includes('scripts') && !file.endsWith('.md')) {
          const stat = fs.statSync(file);
          zeroTokenScripts.filesCount += 1;
          zeroTokenScripts.bytes += stat.size;
          zeroTokenScripts.items.push({ path: relToWs, bytes: stat.size });
        } else if (file.endsWith('.md')) {
          const raw = fs.readFileSync(file, 'utf8');
          recordLayerItem(layers.L2_onDemandReferences, relToWs, raw);
        }
      }
    }
  }

  for (const { base, prefix } of scanRoots) {
    for (const relAgentsRoot of ['agents', 'src/roles', '.claude/agents']) {
      const agentsRoot = path.join(base, relAgentsRoot);
      if (!fs.existsSync(agentsRoot)) continue;
      for (const file of walkFiles(agentsRoot)) {
        if (!file.endsWith('.md')) continue;
        const realKey = path.normalize(file);
        if (seenFiles.has(realKey)) continue;
        seenFiles.add(realKey);
        const relToWs = prefix + path.relative(base, file).replace(/\\/g, '/');
        recordLayerItem(layers.L3_subagentPrompts, relToWs, fs.readFileSync(file, 'utf8'));
      }
    }
  }

  const proofstackDir = path.join(absWs, '.proofstack');
  if (fs.existsSync(proofstackDir)) {
    for (const file of walkFiles(proofstackDir)) {
      if (!file.endsWith('.json')) continue;
      const relToWs = path.relative(absWs, file).replace(/\\/g, '/');
      recordLayerItem(layers.L4_gateArtifacts, relToWs, fs.readFileSync(file, 'utf8'));
    }
  }

  for (const layer of Object.values(layers)) {
    layer.contextWindowPct = pct(layer.estimatedTokens, contextWindow);
  }

  const alwaysLoadedTokens = layers.L0_catalogFrontmatter.estimatedTokens;
  const mainThreadMarkdownMaxTokens =
    layers.L0_catalogFrontmatter.estimatedTokens +
    layers.L1_skillBodies.estimatedTokens +
    layers.L2_onDemandReferences.estimatedTokens;
  const totalAllLayersTokens =
    mainThreadMarkdownMaxTokens +
    layers.L3_subagentPrompts.estimatedTokens +
    layers.L4_gateArtifacts.estimatedTokens;

  const measured =
    layers.L0_catalogFrontmatter.filesCount + layers.L3_subagentPrompts.filesCount > 0;

  return {
    workspace: formatPath(absWs, opts),
    pluginDirs: pluginRoots.map((abs) => formatPath(abs, opts)),
    measured,
    estimator: 'lexical-v1-zero-dep',
    contextWindow,
    layers,
    zeroTokenScripts,
    summary: {
      alwaysLoadedTokens,
      alwaysLoadedPct: pct(alwaysLoadedTokens, contextWindow),
      mainThreadMarkdownMaxTokens,
      mainThreadMarkdownMaxPct: pct(mainThreadMarkdownMaxTokens, contextWindow),
      subagentIsolatedPromptsTokens: layers.L3_subagentPrompts.estimatedTokens,
      gateArtifactsTokens: layers.L4_gateArtifacts.estimatedTokens,
      totalAllLayersTokens
    }
  };
}

/**
 * Load presets catalog from workspace, repository root, or built-in fallback.
 * @param {string} workspaceDir
 * @returns {{ roles: Record<string, { skill: string, tier: TierName, access: string }>, presets: Record<string, { highTier: string, midTier?: string, lowTier: string, readOnly: string }> }}
 */
const BUDGET_KEYS = Object.freeze(['maxSteps', 'maxTotalTokens', 'maxAvgContextTokens']);

/**
 * Validate an optional run budget (`{ maxSteps?, maxTotalTokens?, maxAvgContextTokens? }`).
 * Fails closed: an unknown key or a non-positive-integer limit is a ConfigError, never silently ignored.
 * @param {unknown} raw
 * @param {string} label
 * @returns {RunBudget | null}
 */
export function normalizeBudget(raw, label) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${label} must be an object with ${BUDGET_KEYS.join(', ')}.`);
  }
  /** @type {RunBudget} */
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!BUDGET_KEYS.includes(key)) {
      throw new ConfigError(`${label} has unknown key "${key}". Allowed: ${BUDGET_KEYS.join(', ')}.`);
    }
    if (!Number.isInteger(value) || /** @type {number} */ (value) < 1) {
      throw new ConfigError(`${label}.${key} must be a positive integer.`);
    }
    out[/** @type {keyof RunBudget} */ (key)] = /** @type {number} */ (value);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Compare one observed run (coordinator or subagent) against its budget.
 * Average context per step = (input + cache_read + cache_write) / steps: what the run re-sent each step.
 * @param {RunBudget | null | undefined} budget
 * @param {{ steps: number, usage: TokenUsage } | null} run
 * @returns {{ status: 'WITHIN_BUDGET' | 'OVER_BUDGET' | 'NO_BUDGET' | 'UNVERIFIED_BY_HARNESS', avgContextTokens: number | null, breaches: Array<{ metric: string, limit: number, observed: number }> }}
 */
export function evaluateBudget(budget, run) {
  const avgContextTokens =
    run && run.steps > 0
      ? Math.round((run.usage.inputTokens + run.usage.cacheReadTokens + run.usage.cacheWriteTokens) / run.steps)
      : null;
  if (!budget) return { status: 'NO_BUDGET', avgContextTokens, breaches: [] };
  if (!run || (run.steps === 0 && run.usage.totalTokens === 0)) {
    return { status: 'UNVERIFIED_BY_HARNESS', avgContextTokens, breaches: [] };
  }
  /** @type {Array<{ metric: string, limit: number, observed: number }>} */
  const breaches = [];
  if (budget.maxSteps !== undefined && run.steps > budget.maxSteps) {
    breaches.push({ metric: 'steps', limit: budget.maxSteps, observed: run.steps });
  }
  if (budget.maxTotalTokens !== undefined && run.usage.totalTokens > budget.maxTotalTokens) {
    breaches.push({ metric: 'totalTokens', limit: budget.maxTotalTokens, observed: run.usage.totalTokens });
  }
  if (budget.maxAvgContextTokens !== undefined && avgContextTokens !== null && avgContextTokens > budget.maxAvgContextTokens) {
    breaches.push({ metric: 'avgContextTokens', limit: budget.maxAvgContextTokens, observed: avgContextTokens });
  }
  return { status: breaches.length > 0 ? 'OVER_BUDGET' : 'WITHIN_BUDGET', avgContextTokens, breaches };
}

function loadCatalogWithFallback(workspaceDir) {
  // Source layout keeps roles and presets apart (src/roles.json + src/presets.json);
  // the former combined adapters/presets.json is still accepted.
  /** @type {Array<{ roles: string, presets: string }>} */
  const candidates = [
    { roles: path.join(workspaceDir, 'src', 'roles.json'), presets: path.join(workspaceDir, 'src', 'presets.json') },
    { roles: path.join(workspaceDir, 'adapters', 'presets.json'), presets: path.join(workspaceDir, 'adapters', 'presets.json') },
    { roles: path.join(SRC_ROOT_CANDIDATE, 'roles.json'), presets: path.join(SRC_ROOT_CANDIDATE, 'presets.json') }
  ];
  /** @param {string} p @returns {any} */
  const readJson = (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null; // Fall back cleanly if missing or invalid JSON
    }
  };
  for (const c of candidates) {
    if (!fs.existsSync(c.roles) || !fs.existsSync(c.presets)) continue;
    const rolesDoc = readJson(c.roles);
    const presetsDoc = c.presets === c.roles ? rolesDoc : readJson(c.presets);
    if (rolesDoc && rolesDoc.roles && presetsDoc && presetsDoc.presets) {
      return {
        roles: { ...DEFAULT_ROLE_SPECS, ...rolesDoc.roles },
        presets: { ...BUILTIN_PRESETS, ...presetsDoc.presets },
        coordinatorBudget: normalizeBudget(rolesDoc.coordinatorBudget, 'roles.json coordinatorBudget')
      };
    }
  }
  return { roles: { ...DEFAULT_ROLE_SPECS }, presets: { ...BUILTIN_PRESETS }, coordinatorBudget: null };
}

/**
 * Budget declared for a role in the catalog (own-property lookup only, so names like "constructor" resolve to none).
 * @param {{ roles: Record<string, any> }} catalog
 * @param {string} roleName
 * @returns {RunBudget | null}
 */
function catalogRoleBudget(catalog, roleName) {
  if (!Object.hasOwn(catalog.roles, roleName)) return null;
  return normalizeBudget(catalog.roles[roleName].budget, `presets.json roles.${roleName}.budget`);
}

/**
 * Resolve declared High-Tier and subagent role models from `.agents/roles.json`, `agents/*.md`, or presets.
 * @param {string} workspaceDir
 * @param {{ preset?: string, redact?: boolean, homeDir?: string }} [opts]
 * @returns {DeclaredModelsConfig}
 */
export function resolveDeclaredModels(workspaceDir, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${formatPath(absWs, opts)}`);
  }
  const catalog = loadCatalogWithFallback(absWs);

  if (opts.preset) {
    const tiers = Object.hasOwn(catalog.presets, opts.preset) ? catalog.presets[opts.preset] : undefined;
    if (!tiers) {
      const available = Object.keys(catalog.presets).join(', ');
      throw new ConfigError(`Unknown preset "${opts.preset}". Available: ${available}`);
    }
    /** @type {Record<string, DeclaredRoleModel>} */
    const roles = Object.create(null);
    for (const [roleName, spec] of Object.entries(catalog.roles)) {
      // midTier is optional in presets and falls back to highTier (same rule as build/build.mjs).
      const model = Object.hasOwn(tiers, spec.tier)
        ? tiers[spec.tier]
        : spec.tier === 'midTier'
          ? tiers.highTier
          : 'inherit';
      roles[roleName] = {
        skill: spec.skill,
        tier: spec.tier,
        access: spec.access,
        declaredModel: model,
        modelSource: 'preset',
        inheritsSessionModel: model === 'inherit',
        source: `preset:${opts.preset}`,
        budget: catalogRoleBudget(catalog, roleName)
      };
    }
    return {
      workspace: formatPath(absWs, opts),
      preset: opts.preset,
      source: `preset:${opts.preset}`,
      coordinatorHighTier: {
        declaredModel: tiers.highTier,
        inheritsSessionModel: tiers.highTier === 'inherit',
        source: `preset:${opts.preset}`,
        budget: catalog.coordinatorBudget
      },
      roles
    };
  }

  const rolesJsonPath = path.join(absWs, '.agents', 'roles.json');
  if (fs.existsSync(rolesJsonPath)) {
    const raw = JSON.parse(fs.readFileSync(rolesJsonPath, 'utf8'));
    const highModel = (raw.tiers && raw.tiers.highTier) || 'inherit';
    /** @type {Record<string, DeclaredRoleModel>} */
    const roles = Object.create(null);
    for (const [roleName, entry] of Object.entries(raw.roles || {})) {
      const r = /** @type {any} */ (entry);
      const declaredModel = String(r.model || 'inherit');
      roles[roleName] = {
        skill: String(r.skill || 'unknown'),
        tier: r.tier || 'highTier',
        access: String(r.access || 'read-only'),
        declaredModel,
        // modelSource comes from build.mjs (role | tier | preset); older roles.json files have none.
        modelSource: typeof r.modelSource === 'string' ? r.modelSource : 'unknown',
        inheritsSessionModel: declaredModel === 'inherit',
        source: '.agents/roles.json',
        budget:
          r.budget !== undefined
            ? normalizeBudget(r.budget, `.agents/roles.json roles.${roleName}.budget`)
            : catalogRoleBudget(catalog, roleName)
      };
    }
    return {
      workspace: formatPath(absWs, opts),
      preset: raw.preset || null,
      source: '.agents/roles.json',
      coordinatorHighTier: {
        declaredModel: String(highModel),
        inheritsSessionModel: String(highModel) === 'inherit',
        source: '.agents/roles.json',
        budget:
          raw.coordinatorBudget !== undefined
            ? normalizeBudget(raw.coordinatorBudget, '.agents/roles.json coordinatorBudget')
            : catalog.coordinatorBudget
      },
      roles
    };
  }

  /** @type {Record<string, DeclaredRoleModel>} */
  const roles = Object.create(null);
  let agentSourceDir = 'none';
  for (const relDir of ['.claude/agents', 'agents']) {
    const dir = path.join(absWs, relDir);
    if (!fs.existsSync(dir)) continue;
    agentSourceDir = relDir;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
      const roleName = entry.name.slice(0, -3);
      const parsed = splitMarkdownFrontmatter(fs.readFileSync(path.join(dir, entry.name), 'utf8'));
      const spec = Object.hasOwn(catalog.roles, roleName)
        ? catalog.roles[roleName]
        : { skill: 'custom', tier: 'highTier', access: 'unknown' };
      const declaredModel = parsed.fields.model || 'inherit';
      roles[roleName] = {
        skill: spec.skill,
        tier: spec.tier,
        access: spec.access,
        declaredModel,
        modelSource: 'agent-file',
        inheritsSessionModel: declaredModel === 'inherit',
        source: `${relDir}/${entry.name}`,
        budget: catalogRoleBudget(catalog, roleName)
      };
    }
    if (Object.keys(roles).length > 0) break;
  }

  // Source checkout (src/roles.json + neutral src/roles/*.md): roles declare tiers, not models,
  // so declared models come from the repository default preset.
  if (Object.keys(roles).length === 0 && fs.existsSync(path.join(absWs, 'src', 'roles.json'))) {
    return resolveDeclaredModels(workspaceDir, { ...opts, preset: 'default' });
  }

  const highTierModels = Array.from(
    new Set(
      Object.values(roles)
        .filter((r) => r.tier === 'highTier')
        .map((r) => r.declaredModel)
    )
  );
  const coordModel = highTierModels.length === 1 ? highTierModels[0] : 'inherit';

  return {
    workspace: formatPath(absWs, opts),
    preset: null,
    source: agentSourceDir,
    coordinatorHighTier: {
      declaredModel: coordModel,
      inheritsSessionModel: coordModel === 'inherit',
      source: agentSourceDir,
      budget: catalog.coordinatorBudget
    },
    roles
  };
}

/** @returns {TokenUsage} */
function emptyUsage() {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0
  };
}

/**
 * @param {TokenUsage} dst
 * @param {Partial<TokenUsage>} delta
 */
function addUsage(dst, delta) {
  const inp = Number(delta.inputTokens || 0);
  const cr = Number(delta.cacheReadTokens || 0);
  const cw = Number(delta.cacheWriteTokens || 0);
  const out = Number(delta.outputTokens || 0);
  const th = Number(delta.thinkingTokens || 0);
  dst.inputTokens += inp;
  dst.cacheReadTokens += cr;
  dst.cacheWriteTokens += cw;
  dst.outputTokens += out;
  dst.thinkingTokens += th;
  dst.totalTokens =
    dst.inputTokens + dst.cacheReadTokens + dst.cacheWriteTokens + dst.outputTokens + dst.thinkingTokens;
}

/**
 * Unwrap double-JSON-encoded string arguments found in some tool-call transcripts.
 * @param {unknown} value
 * @returns {string | null}
 */
function unwrapArgString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const inner = JSON.parse(trimmed);
      if (typeof inner === 'string') return inner.trim() || null;
    } catch {
      // Keep raw trimmed value
    }
  }
  return trimmed;
}

/**
 * Parse a single transcript file across Antigravity, Claude Code, Codex CLI, and Gemini CLI formats.
 * @param {string} rawContent
 * @param {string} filePath
 * @returns {{
 *   harness: string,
 *   observedModels: string[],
 *   steps: number,
 *   usage: TokenUsage,
 *   subagentCalls: Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }>
 * }}
 */
export function parseSingleTranscript(rawContent, filePath) {
  const usage = emptyUsage();
  /** @type {Set<string>} */
  const models = new Set();
  let steps = 0;
  let harness = 'unknown';
  /** @type {Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }>} */
  const subagentCalls = [];

  const trimmed = rawContent.trim();
  if (!trimmed) {
    return { harness, observedModels: [], steps: 0, usage, subagentCalls };
  }

  // Check full JSON document first (Gemini CLI session-*.json)
  if (trimmed.startsWith('{')) {
    try {
      const doc = JSON.parse(trimmed);
      if (doc && Array.isArray(doc.messages)) {
        harness = 'gemini-cli';
        for (const msg of doc.messages) {
          if (!msg || typeof msg !== 'object') continue;
          if (msg.type === 'gemini' || msg.role === 'model') {
            steps += 1;
            if (typeof msg.model === 'string' && msg.model.trim()) {
              models.add(msg.model.trim());
            }
            const t = msg.tokens || {};
            addUsage(usage, {
              inputTokens: Number(t.input || 0),
              cacheReadTokens: Number(t.cached || 0),
              outputTokens: Number(t.output || 0),
              thinkingTokens: Number(t.thoughts || 0)
            });
          }
        }
        return { harness, observedModels: Array.from(models), steps, usage, subagentCalls };
      }
    } catch {
      // Not a single JSON object; proceed as JSONL
    }
  }

  const lines = trimmed.split(/\r?\n/);
  /** @type {Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }>} */
  const pendingAgySubagents = [];

  /**
   * Claude Code emits multiple JSONL lines with the same `message.id` as content streams.
   * Deduplicate usage by message ID while keeping maximum observed token counts per message.
   * @type {Map<string, { model: string | null, input: number, cr: number, cw: number, out: number }>}
   */
  const claudeMessages = new Map();
  let claudeAnonIdx = 0;
  /** @type {Map<string, { agentId: string | null, isError: boolean }>} Claude Code tool results keyed by tool_use_id. */
  const claudeToolResults = new Map();

  let prevCodexTotals = { input: 0, cached: 0, output: 0, reasoning: 0 };

  for (const line of lines) {
    const clean = line.trim();
    if (!clean) continue;
    /** @type {any} */
    let obj;
    try {
      obj = JSON.parse(clean);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;

    // 1. Antigravity transcript.jsonl
    if (typeof obj.step_index === 'number' && typeof obj.type === 'string') {
      harness = 'antigravity';
      if (obj.type === 'PLANNER_RESPONSE') {
        steps += 1;
        if (typeof obj.model === 'string' && obj.model.trim()) {
          models.add(obj.model.trim());
        }
        addUsage(usage, {
          inputTokens: Number(obj.input_tokens || 0),
          cacheReadTokens: Number(obj.cache_read_tokens || 0),
          cacheWriteTokens: Number(obj.cache_creation_tokens || 0),
          outputTokens: Number(obj.output_tokens || 0),
          thinkingTokens: Number(obj.thinking_tokens || 0)
        });
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (tc && tc.name === 'invoke_subagent' && tc.args) {
              const callRec = {
                agentType: unwrapArgString(tc.args.TypeName) || 'subagent',
                roleLabel: unwrapArgString(tc.args.Role),
                requestedModel: unwrapArgString(tc.args.Model),
                childConversationId: null
              };
              subagentCalls.push(callRec);
              pendingAgySubagents.push(callRec);
            }
          }
        }
      } else if (obj.type === 'GENERIC' && typeof obj.content === 'string' && pendingAgySubagents.length > 0) {
        const idMatch =
          /conversationId["'\s:=]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
            obj.content
          );
        if (idMatch) {
          const nextPending = pendingAgySubagents.shift();
          if (nextPending) nextPending.childConversationId = idMatch[1];
        }
      }
      continue;
    }

    // 2. Claude Code session.jsonl / subagent.jsonl
    if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
      harness = 'claude-code';
      const msg = obj.message;
      const msgId = typeof msg.id === 'string' && msg.id ? msg.id : `__anon_${++claudeAnonIdx}`;
      const u = msg.usage || {};
      const prev = claudeMessages.get(msgId) || { model: null, input: 0, cr: 0, cw: 0, out: 0 };
      const rawModel = typeof msg.model === 'string' ? msg.model.trim() : '';
      if (rawModel === SYNTHETIC_MODEL) {
        // Harness-generated messages (interruptions, errors) are not model steps.
        continue;
      }
      claudeMessages.set(msgId, {
        model: rawModel ? rawModel : prev.model,
        input: Math.max(prev.input, Number(u.input_tokens || 0)),
        cr: Math.max(prev.cr, Number(u.cache_read_input_tokens || 0)),
        cw: Math.max(prev.cw, Number(u.cache_creation_input_tokens || 0)),
        out: Math.max(prev.out, Number(u.output_tokens || 0))
      });

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && block.type === 'tool_use' && (block.name === 'Agent' || block.name === 'Task')) {
            const inp = block.input || {};
            subagentCalls.push({
              agentType: typeof inp.subagent_type === 'string' ? inp.subagent_type : 'general-purpose',
              roleLabel: typeof inp.description === 'string' ? inp.description : null,
              requestedModel: typeof inp.model === 'string' ? inp.model : null,
              childConversationId: null,
              toolUseId: typeof block.id === 'string' ? block.id : null,
              agentId: null,
              launchError: false
            });
          }
        }
      }
      continue;
    }

    // Claude Code tool results: map each Agent/Task launch to its agentId, or flag a failed launch.
    if (obj.type === 'user' && obj.message && Array.isArray(obj.message.content)) {
      for (const block of obj.message.content) {
        if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
        const tur = obj.toolUseResult;
        const agentId =
          tur && typeof tur === 'object' && typeof tur.agentId === 'string' && tur.agentId ? tur.agentId : null;
        claudeToolResults.set(block.tool_use_id, { agentId, isError: block.is_error === true });
      }
      continue;
    }

    // 3. Codex CLI rollout-*.jsonl
    if (obj.type === 'turn_context' && obj.payload && typeof obj.payload === 'object') {
      harness = 'codex';
      if (typeof obj.payload.model === 'string' && obj.payload.model.trim()) {
        models.add(obj.payload.model.trim());
      }
      continue;
    }
    if (obj.type === 'event_msg' && obj.payload && obj.payload.type === 'token_count') {
      harness = 'codex';
      steps += 1;
      const info = obj.payload.info || {};
      if (info.last_token_usage && typeof info.last_token_usage === 'object') {
        const last = info.last_token_usage;
        addUsage(usage, {
          inputTokens: Number(last.input_tokens || 0),
          cacheReadTokens: Number(last.cached_input_tokens || 0),
          outputTokens: Number(last.output_tokens || 0),
          thinkingTokens: Number(last.reasoning_output_tokens || 0)
        });
      } else if (info.total_token_usage && typeof info.total_token_usage === 'object') {
        const tot = info.total_token_usage;
        const curIn = Number(tot.input_tokens || 0);
        const curCached = Number(tot.cached_input_tokens || 0);
        const curOut = Number(tot.output_tokens || 0);
        const curReas = Number(tot.reasoning_output_tokens || 0);
        addUsage(usage, {
          inputTokens: Math.max(0, curIn - prevCodexTotals.input),
          cacheReadTokens: Math.max(0, curCached - prevCodexTotals.cached),
          outputTokens: Math.max(0, curOut - prevCodexTotals.output),
          thinkingTokens: Math.max(0, curReas - prevCodexTotals.reasoning)
        });
        prevCodexTotals = { input: curIn, cached: curCached, output: curOut, reasoning: curReas };
      }
      continue;
    }
  }

  if (harness === 'claude-code') {
    for (const call of subagentCalls) {
      const result = call.toolUseId ? claudeToolResults.get(call.toolUseId) : undefined;
      if (result) {
        call.agentId = result.agentId;
        call.launchError = result.isError && !result.agentId;
      }
    }
    steps = claudeMessages.size;
    for (const entry of claudeMessages.values()) {
      if (entry.model) models.add(entry.model);
      addUsage(usage, {
        inputTokens: entry.input,
        cacheReadTokens: entry.cr,
        cacheWriteTokens: entry.cw,
        outputTokens: entry.out
      });
    }
  }

  return {
    harness,
    observedModels: Array.from(models),
    steps,
    usage,
    subagentCalls
  };
}

/**
 * Read the optional `agent-<id>.meta.json` written next to a Claude Code subagent transcript.
 * @param {string} childFile
 * @returns {{ toolUseId: string | null, agentType: string | null, description: string | null }}
 */
function readClaudeSubagentMeta(childFile) {
  const metaPath = childFile.replace(/\.jsonl$/, '.meta.json');
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    return {
      toolUseId: typeof meta.toolUseId === 'string' ? meta.toolUseId : null,
      agentType: typeof meta.agentType === 'string' ? meta.agentType : null,
      description: typeof meta.description === 'string' ? meta.description : null
    };
  } catch {
    return { toolUseId: null, agentType: null, description: null };
  }
}

/**
 * Pair Claude Code subagent launches with their transcripts by identity, never by order.
 * A launch matches the transcript whose meta `toolUseId` equals the launch's tool_use id, or
 * whose file name is `agent-<agentId>.jsonl`. Launches that errored without an agent are reported
 * as failed launches, and so are launches that returned an agentId but left no transcript on disk
 * (the agent died before its first step) when `transcriptsResolved` says the subagents folder was read.
 * Only launches with no identity at all (older transcripts without tool results) fall back to
 * pairing with the remaining unmatched transcripts in order. Transcripts left over after that are
 * kept with their meta labels.
 * @param {Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }>} calls
 * @param {string[]} childFiles
 * @param {{ transcriptsResolved?: boolean }} [opts]
 * @returns {{ runs: Array<{ call: { agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }, childFile: string | null }>, failedLaunches: Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'no-transcript' }> }}
 */
export function matchClaudeSubagents(calls, childFiles, opts = {}) {
  const transcriptsResolved = opts.transcriptsResolved === true;
  /** @type {Map<string, string>} */
  const byAgentId = new Map();
  /** @type {Map<string, string>} */
  const byToolUseId = new Map();
  /** @type {Map<string, ReturnType<typeof readClaudeSubagentMeta>>} */
  const metaByFile = new Map();
  for (const file of childFiles) {
    const m = /agent-([^\\/]+)\.jsonl$/.exec(file);
    if (m) byAgentId.set(m[1], file);
    const meta = readClaudeSubagentMeta(file);
    metaByFile.set(file, meta);
    if (meta.toolUseId) byToolUseId.set(meta.toolUseId, file);
  }

  /** @type {Set<string>} */
  const used = new Set();
  /** @type {Array<{ call: { agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean }, childFile: string | null }>} */
  const runs = [];
  /** @type {Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'no-transcript' }>} */
  const failedLaunches = [];

  for (const call of calls) {
    let childFile = null;
    if (call.toolUseId && byToolUseId.has(call.toolUseId)) {
      childFile = /** @type {string} */ (byToolUseId.get(call.toolUseId));
    } else if (call.agentId && byAgentId.has(call.agentId)) {
      childFile = /** @type {string} */ (byAgentId.get(call.agentId));
    }
    if (childFile && used.has(childFile)) childFile = null;
    if (!childFile && call.launchError) {
      failedLaunches.push({ agentType: call.agentType, roleLabel: call.roleLabel, reason: 'launch-error' });
      continue;
    }
    if (!childFile && call.agentId && transcriptsResolved) {
      failedLaunches.push({ agentType: call.agentType, roleLabel: call.roleLabel, reason: 'no-transcript' });
      continue;
    }
    if (childFile) used.add(childFile);
    runs.push({ call, childFile });
  }

  const unusedFiles = () => childFiles.filter((f) => !used.has(f));
  for (const run of runs) {
    if (run.childFile || run.call.agentId) continue;
    const next = unusedFiles().find((f) => {
      const meta = metaByFile.get(f);
      return !(meta && meta.toolUseId);
    });
    if (!next) break;
    run.childFile = next;
    used.add(next);
  }

  for (const file of childFiles) {
    if (used.has(file)) continue;
    const meta = metaByFile.get(file) || { toolUseId: null, agentType: null, description: null };
    const m = /agent-([^\\/]+)\.jsonl$/.exec(file);
    runs.push({
      call: {
        agentType: meta.agentType || 'subagent',
        roleLabel: meta.description,
        requestedModel: null,
        childConversationId: null,
        toolUseId: meta.toolUseId,
        agentId: m ? m[1] : null,
        launchError: false
      },
      childFile: file
    });
  }

  return { runs, failedLaunches };
}

/**
 * Parse one or more root transcripts and resolve child subagent transcripts when present locally.
 * @param {string[]} transcriptPaths
 * @param {{ followSubagents?: boolean, redact?: boolean, homeDir?: string }} [opts]
 * @returns {ObservedTranscriptTree}
 */
export function parseTranscriptTree(transcriptPaths, opts = {}) {
  const followSubagents = opts.followSubagents !== false;
  const coordinatorUsage = emptyUsage();
  let coordinatorSteps = 0;
  /** @type {Set<string>} */
  const coordinatorModels = new Set();
  /** @type {Set<string>} */
  const harnessesDetected = new Set();
  /** @type {string[]} */
  const transcriptsAnalyzed = [];
  /** @type {ObservedSubagentRun[]} */
  const subagents = [];
  /** @type {Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'no-transcript' }>} */
  const failedLaunches = [];

  for (const rawPath of transcriptPaths) {
    const absPath = path.resolve(rawPath);
    if (!fs.existsSync(absPath)) {
      throw new ConfigError(`Transcript file not found: ${formatPath(absPath, opts)}`);
    }
    transcriptsAnalyzed.push(formatPath(absPath, opts));
    const parsed = parseSingleTranscript(fs.readFileSync(absPath, 'utf8'), absPath);
    harnessesDetected.add(parsed.harness);
    coordinatorSteps += parsed.steps;
    for (const m of parsed.observedModels) coordinatorModels.add(m);
    addUsage(coordinatorUsage, parsed.usage);

    if (parsed.harness === 'antigravity') {
      for (const call of parsed.subagentCalls) {
        /** @type {ObservedSubagentRun} */
        const subRun = {
          agentType: call.agentType,
          roleLabel: call.roleLabel,
          requestedModel: call.requestedModel,
          observedModels: [],
          transcriptPath: null,
          steps: 0,
          usage: emptyUsage()
        };
        if (followSubagents && call.childConversationId) {
          const childPath = path.resolve(
            path.dirname(absPath),
            '..',
            '..',
            '..',
            call.childConversationId,
            '.system_generated',
            'logs',
            'transcript.jsonl'
          );
          if (fs.existsSync(childPath)) {
            const childParsed = parseSingleTranscript(fs.readFileSync(childPath, 'utf8'), childPath);
            subRun.observedModels = childParsed.observedModels;
            subRun.transcriptPath = formatPath(childPath, opts);
            subRun.steps = childParsed.steps;
            subRun.usage = childParsed.usage;
            transcriptsAnalyzed.push(formatPath(childPath, opts));
          }
        }
        subagents.push(subRun);
      }
    } else if (parsed.harness === 'claude-code') {
      const baseNoExt = absPath.endsWith('.jsonl') ? absPath.slice(0, -6) : absPath;
      const subDir = path.join(baseNoExt, 'subagents');
      const childFiles = followSubagents && fs.existsSync(subDir)
        ? walkFiles(subDir).filter((f) => f.endsWith('.jsonl'))
        : [];

      const matched = matchClaudeSubagents(parsed.subagentCalls, childFiles, {
        transcriptsResolved: followSubagents && fs.existsSync(subDir)
      });
      for (const failed of matched.failedLaunches) failedLaunches.push(failed);
      for (const { call, childFile } of matched.runs) {
        /** @type {ObservedSubagentRun} */
        const subRun = {
          agentType: call.agentType,
          roleLabel: call.roleLabel,
          requestedModel: call.requestedModel,
          agentId: call.agentId || null,
          observedModels: [],
          transcriptPath: null,
          steps: 0,
          usage: emptyUsage()
        };
        if (childFile && fs.existsSync(childFile)) {
          const childParsed = parseSingleTranscript(fs.readFileSync(childFile, 'utf8'), childFile);
          subRun.observedModels = childParsed.observedModels;
          subRun.transcriptPath = formatPath(childFile, opts);
          subRun.steps = childParsed.steps;
          subRun.usage = childParsed.usage;
          transcriptsAnalyzed.push(formatPath(childFile, opts));
        }
        subagents.push(subRun);
      }
    }
  }

  let subagentTokens = 0;
  let allCacheReads = coordinatorUsage.cacheReadTokens;
  let allPromptInputs =
    coordinatorUsage.inputTokens + coordinatorUsage.cacheReadTokens + coordinatorUsage.cacheWriteTokens;

  for (const s of subagents) {
    subagentTokens += s.usage.totalTokens;
    allCacheReads += s.usage.cacheReadTokens;
    allPromptInputs += s.usage.inputTokens + s.usage.cacheReadTokens + s.usage.cacheWriteTokens;
  }

  const coordinatorTokens = coordinatorUsage.totalTokens;
  const grandTotalTokens = coordinatorTokens + subagentTokens;
  // Re-read cached context dominates raw totals; newTokens is what each step actually adds.
  const newTokens = grandTotalTokens - allCacheReads;

  return {
    transcriptsAnalyzed,
    harnessesDetected: Array.from(harnessesDetected),
    coordinator: {
      observedModels: Array.from(coordinatorModels),
      steps: coordinatorSteps,
      usage: coordinatorUsage
    },
    subagents,
    failedLaunches,
    totals: {
      coordinatorTokens,
      subagentTokens,
      grandTotalTokens,
      newTokens,
      cacheReadTokens: allCacheReads,
      cacheHitRatePct: pct(allCacheReads, allPromptInputs),
      delegatedTokenSharePct: pct(subagentTokens, grandTotalTokens)
    }
  };
}

/**
 * Check whether an observed concrete model satisfies a declared model or tier alias.
 * @param {string} declaredModel
 * @param {string} observedModel
 * @returns {boolean}
 */
export function modelsMatch(declaredModel, observedModel) {
  const d = declaredModel.trim().toLowerCase();
  const o = observedModel.trim().toLowerCase();
  if (!d || !o) return false;
  if (d === o) return true;
  if (d === 'opus') return /claude[-_].*opus|^opus\b/.test(o);
  if (d === 'sonnet') return /claude[-_].*sonnet|^sonnet\b/.test(o);
  if (d === 'haiku') return /claude[-_].*haiku|^haiku\b/.test(o);
  if (d === 'flash_lite' || d === 'flash-lite') return /flash[-_]lite/.test(o);
  if (d === 'flash') return /(?:gemini[-_].*flash|^flash\b)/.test(o) && !/lite/.test(o);
  if (d === 'pro') return /gemini[-_].*pro|^pro\b/.test(o);
  return o.startsWith(d + '-') || o.startsWith(d + ':');
}

/**
 * Budget verdict fields attached to a reconciled run. Separate from the model `status`, which keeps its meaning.
 * @param {RunBudget | null | undefined} budget
 * @param {{ steps: number, usage: TokenUsage } | null} run
 */
function budgetFields(budget, run) {
  const verdict = evaluateBudget(budget, run);
  return {
    budget: budget || null,
    budgetStatus: verdict.status,
    avgContextTokens: verdict.avgContextTokens,
    budgetBreaches: verdict.breaches
  };
}

/**
 * Reconcile declared role/coordinator models against observed transcript execution.
 * @param {DeclaredModelsConfig} declared
 * @param {ObservedTranscriptTree | null} observed
 */
export function reconcileModels(declared, observed) {
  const coordDeclared = declared.coordinatorHighTier.declaredModel;
  const coordObserved = observed ? observed.coordinator.observedModels : [];

  /** @type {'MATCH' | 'INHERITED_RESOLVED' | 'OVERRIDE_OR_DRIFT' | 'UNVERIFIED_BY_HARNESS'} */
  let coordStatus = 'UNVERIFIED_BY_HARNESS';
  if (coordObserved.length > 0) {
    if (coordDeclared === 'inherit') {
      coordStatus = 'INHERITED_RESOLVED';
    } else if (coordObserved.every((m) => modelsMatch(coordDeclared, m))) {
      coordStatus = 'MATCH';
    } else {
      coordStatus = 'OVERRIDE_OR_DRIFT';
    }
  }

  const subagentInvocations = (observed ? observed.subagents : []).map((sub) => {
    // Plugin agents are launched as `<plugin>:<role>`; declared roles are keyed by the bare role name.
    const roleKey = Object.hasOwn(declared.roles, sub.agentType)
      ? sub.agentType
      : sub.agentType.slice(sub.agentType.lastIndexOf(':') + 1);
    const roleSpec = Object.hasOwn(declared.roles, roleKey) ? declared.roles[roleKey] : null;
    const declaredModel = roleSpec ? roleSpec.declaredModel : null;
    const effectiveObserved =
      sub.observedModels.length > 0
        ? sub.observedModels
        : sub.requestedModel && sub.requestedModel !== 'inherit'
          ? [sub.requestedModel]
          : [];

    /** @type {'MATCH' | 'INHERITED_RESOLVED' | 'OVERRIDE_OR_DRIFT' | 'UNVERIFIED_BY_HARNESS'} */
    let status = 'UNVERIFIED_BY_HARNESS';
    if (effectiveObserved.length > 0) {
      if (!declaredModel || declaredModel === 'inherit') {
        status = 'INHERITED_RESOLVED';
      } else if (effectiveObserved.every((m) => modelsMatch(declaredModel, m))) {
        status = 'MATCH';
      } else {
        status = 'OVERRIDE_OR_DRIFT';
      }
    }

    return {
      agentType: sub.agentType,
      roleLabel: sub.roleLabel,
      tier: roleSpec ? roleSpec.tier : null,
      declaredModel,
      requestedModel: sub.requestedModel,
      observedModels: sub.observedModels,
      status,
      steps: sub.steps,
      totalTokens: sub.usage.totalTokens,
      ...budgetFields(roleSpec ? roleSpec.budget : null, sub)
    };
  });

  return {
    coordinator: {
      role: 'High-Tier Coordinator',
      declaredModel: coordDeclared,
      observedModels: coordObserved,
      resolvedModel: coordObserved.length > 0 ? coordObserved[0] : null,
      status: coordStatus,
      ...budgetFields(declared.coordinatorHighTier.budget, observed ? observed.coordinator : null)
    },
    subagentInvocations
  };
}

/**
 * Opt-in local discovery (`--discover-local` only) of the most recent root session transcript.
 * Never invoked unless explicitly requested via CLI flag.
 * @param {string} workspaceDir
 * @param {string} [homeDir]
 * @returns {string[]}
 */
export function discoverLocalTranscripts(workspaceDir, homeDir = os.homedir()) {
  /** @type {Array<{ file: string, mtimeMs: number }>} */
  const candidates = [];

  // 1. Antigravity brain transcripts
  const agyBrain = path.join(homeDir, '.gemini', 'antigravity', 'brain');
  if (fs.existsSync(agyBrain)) {
    for (const entry of fs.readdirSync(agyBrain, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tFile = path.join(agyBrain, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(tFile)) {
        candidates.push({ file: tFile, mtimeMs: fs.statSync(tFile).mtimeMs });
      }
    }
  }

  // 2. Claude Code project transcripts matching workspace slug when possible
  const claudeProjects = path.join(homeDir, '.claude', 'projects');
  if (fs.existsSync(claudeProjects)) {
    const wsSlug = path.resolve(workspaceDir).replace(/[:\\/]/g, '-').toLowerCase();
    for (const proj of fs.readdirSync(claudeProjects, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue;
      if (!proj.name.toLowerCase().includes(path.basename(workspaceDir).toLowerCase()) &&
          proj.name.toLowerCase() !== wsSlug) {
        continue;
      }
      const projDir = path.join(claudeProjects, proj.name);
      for (const f of fs.readdirSync(projDir, { withFileTypes: true })) {
        if (f.isFile() && f.name.endsWith('.jsonl')) {
          const full = path.join(projDir, f.name);
          candidates.push({ file: full, mtimeMs: fs.statSync(full).mtimeMs });
        }
      }
    }
  }

  // 3. Codex CLI sessions
  const codexDir = path.join(homeDir, '.codex', 'sessions');
  if (fs.existsSync(codexDir)) {
    for (const f of walkFiles(codexDir)) {
      if (f.endsWith('.jsonl')) {
        candidates.push({ file: f, mtimeMs: fs.statSync(f).mtimeMs });
      }
    }
  }

  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return candidates.length > 0 ? [candidates[0].file] : [];
}

/**
 * Parse CLI flags supporting repeatable `--transcript <path>` and boolean flags.
 * @param {string[]} args
 * @param {Set<string>} booleanFlags
 * @param {Set<string>} repeatableFlags
 * @returns {{ flags: Record<string, string>, lists: Record<string, string[]> }}
 */
function parseArgs(args, booleanFlags, repeatableFlags = new Set()) {
  /** @type {Record<string, string>} */
  const flags = Object.create(null);
  /** @type {Record<string, string[]>} */
  const lists = Object.create(null);

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      throw new ConfigError(`Unexpected positional argument "${token}".`);
    }
    const eqIdx = token.indexOf('=');
    let key;
    let val;
    if (eqIdx !== -1) {
      key = token.slice(2, eqIdx);
      val = token.slice(eqIdx + 1);
    } else {
      key = token.slice(2);
      if (booleanFlags.has(key)) {
        flags[key] = 'true';
        continue;
      }
      const next = args[i + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new ConfigError(`Missing value for flag --${key}`);
      }
      val = next;
      i++;
    }

    if (repeatableFlags.has(key)) {
      if (!lists[key]) lists[key] = [];
      lists[key].push(val);
    } else {
      flags[key] = val;
    }
  }

  return { flags, lists };
}

/**
 * Render human-readable markdown/text summary for `models`, `tokens`, or `report`.
 * @param {{
 *   mode: 'models' | 'tokens' | 'report',
 *   declared?: DeclaredModelsConfig,
 *   reconciliation?: ReturnType<typeof reconcileModels>,
 *   offlineOverhead?: ReturnType<typeof analyzeOfflineOverhead>,
 *   observedUsage?: ObservedTranscriptTree | null
 * }} payload
 * @returns {string}
 */
/**
 * ` | budget=…` suffix for a reconciled run; empty when no budget is declared.
 * @param {{ budgetStatus?: string, avgContextTokens?: number | null, budgetBreaches?: Array<{ metric: string, limit: number, observed: number }> }} run
 */
function budgetLabel(run) {
  if (!run.budgetStatus || run.budgetStatus === 'NO_BUDGET') return '';
  const breaches = (run.budgetBreaches || []).map((b) => `${b.metric} ${b.observed} > ${b.limit}`).join(', ');
  const ctx = run.avgContextTokens !== null && run.avgContextTokens !== undefined ? ` (avg_context=${run.avgContextTokens})` : '';
  return ` | budget=${run.budgetStatus}${breaches ? `: ${breaches}` : ''}${ctx}`;
}

function renderHumanReport(payload) {
  /** @type {string[]} */
  const lines = [];

  if ((payload.mode === 'models' || payload.mode === 'report') && payload.declared && payload.reconciliation) {
    const dec = payload.declared;
    const rec = payload.reconciliation;
    lines.push('### Model Execution Matrix');
    lines.push(`- Config source: ${dec.source}${dec.preset ? ` (preset=${dec.preset})` : ''}`);
    lines.push(
      `- High-Tier Coordinator: declared=${rec.coordinator.declaredModel} | observed=${
        rec.coordinator.observedModels.join(', ') || 'UNVERIFIED_BY_HARNESS'
      } | status=${rec.coordinator.status}${budgetLabel(rec.coordinator)}`
    );
    lines.push('- Declared Subagent Roles:');
    for (const [roleName, spec] of Object.entries(dec.roles)) {
      lines.push(
        `  - ${roleName} (${spec.skill}, ${spec.tier}): declared=${spec.declaredModel} | modelSource=${spec.modelSource}`
      );
    }
    if (rec.subagentInvocations.length > 0) {
      lines.push('- Observed Subagent Invocations:');
      for (const inv of rec.subagentInvocations) {
        const obsLabel = inv.observedModels.join(', ') || inv.requestedModel || 'UNVERIFIED_BY_HARNESS';
        lines.push(
          `  - ${inv.agentType}${inv.roleLabel ? ` [${inv.roleLabel}]` : ''}: declared=${
            inv.declaredModel || 'n/a'
          } | observed=${obsLabel} | status=${inv.status} | tokens=${inv.totalTokens}${budgetLabel(inv)}`
        );
      }
    }
    lines.push('');
  }

  if ((payload.mode === 'tokens' || payload.mode === 'report') && payload.offlineOverhead) {
    const off = payload.offlineOverhead;
    lines.push(`### Offline Token Overhead (estimated, window=${off.contextWindow})`);
    if (!off.measured) {
      lines.push(
        '- NOT_MEASURED: no skills/ or agents/ found in the workspace. Pass --plugin-dir <path> with the installed plugin folder.'
      );
    } else {
      lines.push(
        `- L0 Catalog Frontmatter (always active): ~${off.layers.L0_catalogFrontmatter.estimatedTokens} tokens (${off.layers.L0_catalogFrontmatter.bytes} B, ${off.layers.L0_catalogFrontmatter.contextWindowPct}%)`
      );
      lines.push(
        `- L1 Skill Bodies (on skill activation): ~${off.layers.L1_skillBodies.estimatedTokens} tokens (${off.layers.L1_skillBodies.bytes} B, ${off.layers.L1_skillBodies.contextWindowPct}%)`
      );
      lines.push(
        `- L2 References & Playbooks (on demand): ~${off.layers.L2_onDemandReferences.estimatedTokens} tokens (${off.layers.L2_onDemandReferences.bytes} B, ${off.layers.L2_onDemandReferences.contextWindowPct}%)`
      );
      lines.push(
        `- L3 Subagent System Prompts (isolated windows): ~${off.layers.L3_subagentPrompts.estimatedTokens} tokens (${off.layers.L3_subagentPrompts.bytes} B)`
      );
      lines.push(
        `- L4 Gate Artifacts (.proofstack/*.json): ~${off.layers.L4_gateArtifacts.estimatedTokens} tokens (${off.layers.L4_gateArtifacts.bytes} B)`
      );
      lines.push(
        `- Zero-Token Deterministic Scripts (excluded from LLM prompt): ${off.zeroTokenScripts.filesCount} file(s), ${off.zeroTokenScripts.bytes} B`
      );
    }
    lines.push('');

    if (payload.observedUsage) {
      const obs = payload.observedUsage;
      lines.push(`### Observed Session Token Usage (harnesses=${obs.harnessesDetected.join(', ')})`);
      lines.push(
        `- High-Tier Coordinator (${obs.coordinator.steps} steps): total=${obs.coordinator.usage.totalTokens} (input=${obs.coordinator.usage.inputTokens}, cache_read=${obs.coordinator.usage.cacheReadTokens}, cache_write=${obs.coordinator.usage.cacheWriteTokens}, output=${obs.coordinator.usage.outputTokens}, thinking=${obs.coordinator.usage.thinkingTokens})`
      );
      lines.push(
        `- Subagents (${obs.subagents.length} run(s)): total=${obs.totals.subagentTokens} | delegated_share=${obs.totals.delegatedTokenSharePct}% (derived)`
      );
      lines.push(
        `- Grand Total: ${obs.totals.grandTotalTokens} tokens | cache_hit_rate=${obs.totals.cacheHitRatePct}% (derived)`
      );
      lines.push(
        `- New Tokens (input + cache_write + output + thinking, excludes cache re-reads): ${obs.totals.newTokens} | cache_read=${obs.totals.cacheReadTokens}`
      );
      if (obs.failedLaunches && obs.failedLaunches.length > 0) {
        lines.push(`- Failed Subagent Launches (no transcript, 0 tokens): ${obs.failedLaunches.length}`);
        for (const f of obs.failedLaunches) {
          lines.push(`  - ${f.agentType}${f.roleLabel ? ` [${f.roleLabel}]` : ''}: ${f.reason}`);
        }
      }
      lines.push('');
    } else {
      lines.push('### Observed Session Token Usage');
      lines.push('- No transcript provided (pass --transcript <path> or opt-in --discover-local).');
      lines.push('');
    }
  }

  return lines.join('\n').trimEnd() + '\n';
}

function printUsage() {
  process.stdout.write(
    [
      'Bibman Orchestrator — Zero-Dependency Model & Token Telemetry CLI',
      '',
      'Usage:',
      '  telemetry.mjs models [--workspace <dir>] [--preset <name>] [--transcript <path>...] [--discover-local] [--raw-paths] [--json]',
      '  telemetry.mjs tokens [--workspace <dir>] [--transcript <path>...] [--discover-local] [--context-window <N>] [--plugin-dir <path>...] [--raw-paths] [--json]',
      '  telemetry.mjs report [--workspace <dir>] [--preset <name>] [--transcript <path>...] [--discover-local] [--context-window <N>] [--plugin-dir <path>...] [--raw-paths] [--json]',
      ''
    ].join('\n')
  );
}

/**
 * Execute telemetry CLI subcommands.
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
    if (!['models', 'tokens', 'report'].includes(subcommand)) {
      throw new ConfigError(`Unknown subcommand "${subcommand}". Expected: models, tokens, report.`);
    }

    const booleanFlags = new Set(['json', 'discover-local', 'raw-paths', 'no-follow-subagents']);
    const repeatableFlags = new Set(['transcript', 'plugin-dir']);
    const { flags, lists } = parseArgs(rest, booleanFlags, repeatableFlags);

    const allowedKeys = new Set([
      'workspace',
      'preset',
      'context-window',
      'json',
      'discover-local',
      'raw-paths',
      'no-follow-subagents',
      'plugin-dir'
    ]);
    for (const k of [...Object.keys(flags), ...Object.keys(lists)]) {
      if (!allowedKeys.has(k) && !repeatableFlags.has(k)) {
        throw new ConfigError(`Unknown flag --${k}`);
      }
    }

    const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
    const redact = flags['raw-paths'] !== 'true';
    const followSubagents = flags['no-follow-subagents'] !== 'true';
    const jsonOut = flags.json === 'true';
    const contextWindow =
      flags['context-window'] !== undefined ? Number(flags['context-window']) : 200000;

    if (flags['context-window'] !== undefined && (!Number.isInteger(contextWindow) || contextWindow <= 0)) {
      throw new ConfigError(`--context-window must be a positive integer (received "${flags['context-window']}").`);
    }

    const pluginDirs = lists['plugin-dir'] ? [...lists['plugin-dir']] : [];
    let transcriptPaths = lists.transcript ? [...lists.transcript] : [];
    if (transcriptPaths.length === 0 && flags['discover-local'] === 'true') {
      transcriptPaths = discoverLocalTranscripts(workspaceDir);
    }

    const observed =
      transcriptPaths.length > 0
        ? parseTranscriptTree(transcriptPaths, { followSubagents, redact })
        : null;

    if (subcommand === 'models') {
      const declared = resolveDeclaredModels(workspaceDir, { preset: flags.preset, redact });
      const reconciliation = reconcileModels(declared, observed);
      const out = {
        schemaVersion: '1.0',
        declared,
        observed: observed
          ? {
              transcriptsAnalyzed: observed.transcriptsAnalyzed,
              harnessesDetected: observed.harnessesDetected,
              coordinator: observed.coordinator,
              subagents: observed.subagents
            }
          : null,
        reconciliation
      };
      if (jsonOut) {
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } else {
        process.stdout.write(renderHumanReport({ mode: 'models', declared, reconciliation }));
      }
      return 0;
    }

    if (subcommand === 'tokens') {
      const offlineOverhead = analyzeOfflineOverhead(workspaceDir, { contextWindow, redact, pluginDirs });
      const out = {
        schemaVersion: '1.0',
        offlineOverhead,
        observedUsage: observed
      };
      if (jsonOut) {
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } else {
        process.stdout.write(renderHumanReport({ mode: 'tokens', offlineOverhead, observedUsage: observed }));
      }
      return 0;
    }

    const declared = resolveDeclaredModels(workspaceDir, { preset: flags.preset, redact });
    const reconciliation = reconcileModels(declared, observed);
    const offlineOverhead = analyzeOfflineOverhead(workspaceDir, { contextWindow, redact, pluginDirs });
    const out = {
      schemaVersion: '1.0',
      declared,
      reconciliation,
      offlineOverhead,
      observedUsage: observed
    };
    if (jsonOut) {
      process.stdout.write(JSON.stringify(out, null, 2) + '\n');
    } else {
      process.stdout.write(
        renderHumanReport({
          mode: 'report',
          declared,
          reconciliation,
          offlineOverhead,
          observedUsage: observed
        })
      );
    }
    return 0;
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[bibman-telemetry] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[bibman-telemetry] INTERNAL_ERROR: ${msg}\n`);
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
