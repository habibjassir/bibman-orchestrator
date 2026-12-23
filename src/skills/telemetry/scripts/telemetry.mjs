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
 *   effort?: string | null,
 *   launchModel?: string | null,
 *   budget?: RunBudget | null
 * }} DeclaredRoleModel
 * @typedef {{
 *   maxSteps?: number,
 *   maxNewTokens?: number,
 *   maxEstimatedCostUsd?: number,
 *   maxOverheadAboveBaselineTokens?: number,
 *   maxTotalTokens?: number,
 *   maxAvgContextTokens?: number
 * }} RunBudget
 * @typedef {{
 *   input: number,
 *   output: number,
 *   cacheReadMultiplier: number,
 *   cacheWriteMultiplier: number,
 *   maxPromptTokens?: number
 * }} ModelPrice
 * @typedef {{ asOf: string, source: string, currency: string, models: Record<string, ModelPrice> }} PriceTable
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
 *   newTokens: number,
 *   estimatedCostUsd: number | null,
 *   unpricedModels: string[],
 *   baselineContextTokens: number | null,
 *   peakContextTokens: number | null
 * }} RunCostFields
 * @typedef {{
 *   agentType: string,
 *   roleLabel: string | null,
 *   requestedModel: string | null,
 *   agentId?: string | null,
 *   observedModels: string[],
 *   transcriptPath: string | null,
 *   steps: number,
 *   usage: TokenUsage,
 *   usageByModel?: Record<string, TokenUsage>,
 *   contextPerStep?: number[],
 *   activities?: Record<string, { steps: number, newTokens: number }>,
 *   toolCalls?: Record<string, number>,
 *   engineCalls?: Array<{ script: string, subcommand: string | null, status: string }>,
 *   outcome?: { verdict: string, findings: { critical: number, high: number, medium: number, low: number } } | null
 * } & Partial<RunCostFields>} ObservedSubagentRun
 * @typedef {{
 *   transcriptsAnalyzed: string[],
 *   harnessesDetected: string[],
 *   coordinator: {
 *     observedModels: string[],
 *     steps: number,
 *     usage: TokenUsage,
 *     usageByModel?: Record<string, TokenUsage>,
 *     contextPerStep?: number[],
 *     activities?: Record<string, { steps: number, newTokens: number }>,
 *     toolCalls?: Record<string, number>,
 *     blockedCalls?: Record<string, number>,
 *     projectReads?: number,
 *     engineCalls?: Array<{ script: string, subcommand: string | null, status: string }>,
 *     skillsInvoked?: string[],
 *     launches?: Array<{ agentType: string, roleLabel: string | null, launchError: boolean }>
 *   } & Partial<RunCostFields>,
 *   subagents: ObservedSubagentRun[],
 *   failedLaunches: Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'blocked-by-hook' | 'no-transcript' }>,
 *   totals: {
 *     coordinatorTokens: number,
 *     subagentTokens: number,
 *     grandTotalTokens: number,
 *     newTokens: number,
 *     cacheReadTokens: number,
 *     estimatedCostUsd: number | null,
 *     unpricedModels: string[],
 *     pricingAsOf: string | null,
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
  // Installed plugins are scanned first: they are what the harness loads. A skill or agent with the same
  // relative path in the workspace (for example the plugin's own source checkout) is the same item and is
  // counted once.
  /** @type {Array<{ base: string, prefix: string }>} */
  const scanRoots = [
    ...pluginRoots.map((abs) => ({ base: abs, prefix: `plugin:${path.basename(abs)}/` })),
    { base: absWs, prefix: '' }
  ];
  /** @type {Set<string>} Logical identity of each counted item: `skill:<path under skills/>` or `agent:<file name>`. */
  const seenItems = new Set();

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
        if (seenItems.has(`skill:${relToSkills}`)) continue;
        seenItems.add(`skill:${relToSkills}`);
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
        const agentKey = `agent:${path.basename(file)}`;
        if (seenItems.has(agentKey)) continue;
        seenItems.add(agentKey);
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

/** Budget keys for subagent roles (schema v2). */
const ROLE_BUDGET_KEYS = Object.freeze(['maxSteps', 'maxNewTokens', 'maxEstimatedCostUsd']);
/** Budget keys for the coordinator: the role keys plus growth above the session baseline. */
const COORDINATOR_BUDGET_KEYS = Object.freeze([...ROLE_BUDGET_KEYS, 'maxOverheadAboveBaselineTokens']);
/** Schema v1 keys, still read for one release: their breaches are warnings, never the verdict. */
const DEPRECATED_BUDGET_KEYS = Object.freeze(['maxTotalTokens', 'maxAvgContextTokens']);

/**
 * Validate an optional run budget (ADR 002, schema v2).
 * Fails closed: an unknown key, a coordinator-only key on a role, or an invalid limit is a ConfigError.
 * `maxEstimatedCostUsd` is a positive number; every other limit is a positive integer.
 * @param {unknown} raw
 * @param {string} label
 * @param {{ scope?: 'role' | 'coordinator' }} [opts]
 * @returns {RunBudget | null}
 */
export function normalizeBudget(raw, label, opts = {}) {
  if (raw === undefined || raw === null) return null;
  const allowed = [...(opts.scope === 'coordinator' ? COORDINATOR_BUDGET_KEYS : ROLE_BUDGET_KEYS), ...DEPRECATED_BUDGET_KEYS];
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError(`${label} must be an object with ${allowed.join(', ')}.`);
  }
  /** @type {RunBudget} */
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.includes(key)) {
      throw new ConfigError(`${label} has unknown key "${key}". Allowed: ${allowed.join(', ')}.`);
    }
    if (key === 'maxEstimatedCostUsd') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new ConfigError(`${label}.${key} must be a positive number (US dollars).`);
      }
    } else if (!Number.isInteger(value) || /** @type {number} */ (value) < 1) {
      throw new ConfigError(`${label}.${key} must be a positive integer.`);
    }
    out[/** @type {keyof RunBudget} */ (key)] = /** @type {number} */ (value);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Validate a price table (`pricing.json`). Fails closed on a malformed entry.
 * @param {unknown} raw
 * @param {string} label
 * @returns {PriceTable}
 */
export function normalizePriceTable(raw, label) {
  const doc = /** @type {any} */ (raw);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new ConfigError(`${label} must be an object.`);
  for (const key of ['asOf', 'source', 'currency']) {
    const value = Object.hasOwn(doc, key) ? doc[key] : undefined;
    if (typeof value !== 'string' || !value.trim()) throw new ConfigError(`${label}.${key} must be a non-empty string.`);
  }
  if (!doc.models || typeof doc.models !== 'object' || Array.isArray(doc.models)) {
    throw new ConfigError(`${label}.models must be an object keyed by model id.`);
  }
  /** @type {Record<string, ModelPrice>} */
  const models = Object.create(null);
  for (const [id, entry] of Object.entries(doc.models)) {
    const e = /** @type {any} */ (entry);
    if (!e || typeof e !== 'object') throw new ConfigError(`${label}.models.${id} must be an object.`);
    for (const key of ['input', 'output', 'cacheReadMultiplier', 'cacheWriteMultiplier']) {
      const value = Object.hasOwn(e, key) ? e[key] : undefined;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw new ConfigError(`${label}.models.${id}.${key} must be a non-negative number.`);
      }
    }
    if (e.maxPromptTokens !== undefined && !(Number.isInteger(e.maxPromptTokens) && e.maxPromptTokens > 0)) {
      throw new ConfigError(`${label}.models.${id}.maxPromptTokens must be a positive integer.`);
    }
    models[id] = {
      input: e.input,
      output: e.output,
      cacheReadMultiplier: e.cacheReadMultiplier,
      cacheWriteMultiplier: e.cacheWriteMultiplier,
      ...(e.maxPromptTokens !== undefined ? { maxPromptTokens: e.maxPromptTokens } : {})
    };
  }
  return { asOf: doc.asOf, source: doc.source, currency: doc.currency, models };
}

/** Price table shipped with the skill: `<skill>/pricing.json`, next to `scripts/`. */
const DEFAULT_PRICING_PATH = path.resolve(__dirname, '..', 'pricing.json');

/**
 * Load the price table. A missing file yields an empty table (every model UNPRICED); a malformed one is a ConfigError.
 * @param {string} [filePath]
 * @returns {PriceTable}
 */
export function loadPricing(filePath = DEFAULT_PRICING_PATH) {
  if (!fs.existsSync(filePath)) return { asOf: '', source: '', currency: 'USD', models: Object.create(null) };
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new ConfigError(`pricing.json is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return normalizePriceTable(raw, 'pricing.json');
}

/**
 * New tokens of a run: input + cache writes + output + thinking. Cache re-reads are left out.
 * @param {TokenUsage} usage
 * @returns {number}
 */
export function newTokensOf(usage) {
  return usage.inputTokens + usage.cacheWriteTokens + usage.outputTokens + usage.thinkingTokens;
}

/**
 * Estimated cost of a run in US dollars from per-model usage. Thinking tokens bill as output.
 * Returns null (never a guess) when any model with usage has no price, listing it in `unpricedModels`. A price with
 * `maxPromptTokens` holds only up to that prompt size: a run with a larger (or unknown) peak prompt is unpriced.
 * @param {Record<string, TokenUsage> | undefined} usageByModel
 * @param {PriceTable} pricing
 * @param {number | null} [peakPromptTokens] largest prompt of any step in the run
 * @returns {{ estimatedCostUsd: number | null, unpricedModels: string[] }}
 */
export function estimateCostUsd(usageByModel, pricing, peakPromptTokens = null) {
  /** @type {string[]} */
  const unpricedModels = [];
  let cost = 0;
  for (const [model, u] of Object.entries(usageByModel || {})) {
    if (u.totalTokens === 0) continue;
    const price = model && Object.hasOwn(pricing.models, model) ? pricing.models[model] : null;
    const outOfRange = price && price.maxPromptTokens !== undefined && !(peakPromptTokens !== null && peakPromptTokens <= price.maxPromptTokens);
    if (!price || outOfRange) {
      unpricedModels.push(model || 'unknown');
      continue;
    }
    cost +=
      (u.inputTokens * price.input +
        u.cacheWriteTokens * price.input * price.cacheWriteMultiplier +
        u.cacheReadTokens * price.input * price.cacheReadMultiplier +
        (u.outputTokens + u.thinkingTokens) * price.output) /
      1e6;
  }
  if (unpricedModels.length > 0 || !usageByModel) return { estimatedCostUsd: null, unpricedModels };
  return { estimatedCostUsd: Math.round(cost * 10000) / 10000, unpricedModels };
}

/**
 * Cost fields of one run: new tokens, estimated cost, and context baseline and peak.
 * @param {{ usage: TokenUsage, usageByModel?: Record<string, TokenUsage>, contextPerStep?: number[] }} run
 * @param {PriceTable} pricing
 * @returns {RunCostFields}
 */
export function runCostFields(run, pricing) {
  const ctx = run.contextPerStep || [];
  const peak = ctx.some((n) => n > 0) ? Math.max(...ctx) : null;
  return {
    newTokens: newTokensOf(run.usage),
    ...estimateCostUsd(run.usageByModel, pricing, peak),
    // Steps with no prompt context (a compaction boundary or a resumed session's first record) are not the baseline.
    baselineContextTokens: ctx.find((n) => n > 0) ?? null,
    peakContextTokens: peak
  };
}

/**
 * Compare one observed run (coordinator or subagent) against its budget.
 * Schema v2 metrics decide the verdict; deprecated v1 metrics only add warnings.
 * Average context per step = (input + cache_read + cache_write) / steps, kept for reference.
 * @param {RunBudget | null | undefined} budget
 * @param {({ steps: number, usage: TokenUsage, usageByModel?: Record<string, TokenUsage>, contextPerStep?: number[] }) | null} run
 * @param {{ pricing?: PriceTable }} [opts]
 * @returns {{
 *   status: 'WITHIN_BUDGET' | 'OVER_BUDGET' | 'NO_BUDGET' | 'UNVERIFIED_BY_HARNESS' | 'UNPRICED',
 *   avgContextTokens: number | null,
 *   breaches: Array<{ metric: string, limit: number, observed: number }>,
 *   warnings: Array<{ metric: string, limit: number, observed: number, deprecatedKey: string }>,
 *   deprecatedKeys: string[]
 * } & RunCostFields & { overheadAboveBaselineTokens: number | null }}
 */
export function evaluateBudget(budget, run, opts = {}) {
  const pricing = opts.pricing || loadPricing();
  const avgContextTokens =
    run && run.steps > 0
      ? Math.round((run.usage.inputTokens + run.usage.cacheReadTokens + run.usage.cacheWriteTokens) / run.steps)
      : null;
  const cost = run
    ? runCostFields(run, pricing)
    : { newTokens: 0, estimatedCostUsd: null, unpricedModels: [], baselineContextTokens: null, peakContextTokens: null };
  const overheadAboveBaselineTokens =
    cost.baselineContextTokens !== null && cost.peakContextTokens !== null
      ? cost.peakContextTokens - cost.baselineContextTokens
      : null;
  const deprecatedKeys = budget ? DEPRECATED_BUDGET_KEYS.filter((k) => Object.hasOwn(budget, k)) : [];
  const base = { avgContextTokens, ...cost, overheadAboveBaselineTokens, deprecatedKeys };
  if (!budget) return { status: 'NO_BUDGET', breaches: [], warnings: [], ...base };
  if (!run || (run.steps === 0 && run.usage.totalTokens === 0)) {
    return { status: 'UNVERIFIED_BY_HARNESS', breaches: [], warnings: [], ...base };
  }
  /** @type {Array<{ metric: string, limit: number, observed: number }>} */
  const breaches = [];
  if (budget.maxSteps !== undefined && run.steps > budget.maxSteps) {
    breaches.push({ metric: 'steps', limit: budget.maxSteps, observed: run.steps });
  }
  if (budget.maxNewTokens !== undefined && cost.newTokens > budget.maxNewTokens) {
    breaches.push({ metric: 'newTokens', limit: budget.maxNewTokens, observed: cost.newTokens });
  }
  if (
    budget.maxEstimatedCostUsd !== undefined &&
    cost.estimatedCostUsd !== null &&
    cost.estimatedCostUsd > budget.maxEstimatedCostUsd
  ) {
    breaches.push({ metric: 'estimatedCostUsd', limit: budget.maxEstimatedCostUsd, observed: cost.estimatedCostUsd });
  }
  if (
    budget.maxOverheadAboveBaselineTokens !== undefined &&
    overheadAboveBaselineTokens !== null &&
    overheadAboveBaselineTokens > budget.maxOverheadAboveBaselineTokens
  ) {
    breaches.push({
      metric: 'overheadAboveBaselineTokens',
      limit: budget.maxOverheadAboveBaselineTokens,
      observed: overheadAboveBaselineTokens
    });
  }
  /** @type {Array<{ metric: string, limit: number, observed: number, deprecatedKey: string }>} */
  const warnings = [];
  if (budget.maxTotalTokens !== undefined && run.usage.totalTokens > budget.maxTotalTokens) {
    warnings.push({ metric: 'totalTokens', limit: budget.maxTotalTokens, observed: run.usage.totalTokens, deprecatedKey: 'maxTotalTokens' });
  }
  if (budget.maxAvgContextTokens !== undefined && avgContextTokens !== null && avgContextTokens > budget.maxAvgContextTokens) {
    warnings.push({ metric: 'avgContextTokens', limit: budget.maxAvgContextTokens, observed: avgContextTokens, deprecatedKey: 'maxAvgContextTokens' });
  }
  /** @type {'WITHIN_BUDGET' | 'OVER_BUDGET' | 'UNPRICED'} */
  let status = breaches.length > 0 ? 'OVER_BUDGET' : 'WITHIN_BUDGET';
  if (status === 'WITHIN_BUDGET' && budget.maxEstimatedCostUsd !== undefined && cost.estimatedCostUsd === null) {
    status = 'UNPRICED';
  }
  return { status, breaches, warnings, ...base };
}

/**
 * Load the role catalog and presets from the workspace, the repository source, or built-in fallbacks.
 * @param {string} workspaceDir
 * @returns {{ roles: Record<string, any>, presets: Record<string, { highTier: string, midTier?: string, lowTier: string, readOnly: string }>, coordinatorBudget: RunBudget | null }}
 */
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
        coordinatorBudget: normalizeBudget(rolesDoc.coordinatorBudget, 'roles.json coordinatorBudget', { scope: 'coordinator' })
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
  return normalizeBudget(catalog.roles[roleName].budget, `roles.json roles.${roleName}.budget`);
}

/** Table the bundle doctor writes at the start of a run (ADR 005), relative to the workspace. */
export const RESOLVED_MODELS_FILE = path.join('.bibman', 'models.resolved.json');

/**
 * Resolve declared High-Tier and subagent role models. Without `--preset`, the run's resolved table
 * (`.bibman/models.resolved.json`, written by the doctor preflight) wins over the static sources, so a
 * model the person chose for the run is the declared one, not drift.
 * @param {string} workspaceDir
 * @param {{ preset?: string, redact?: boolean, homeDir?: string, pluginDirs?: string[] }} [opts]
 * @returns {DeclaredModelsConfig}
 */
export function resolveDeclaredModels(workspaceDir, opts = {}) {
  const base = resolveStaticDeclaredModels(workspaceDir, opts);
  if (opts.preset) return base;
  return applyRunModels(base, path.resolve(workspaceDir));
}

/**
 * Overlay the doctor's resolved table on the static declaration. Invalid or missing files leave it unchanged.
 * @param {DeclaredModelsConfig} base
 * @param {string} absWs
 * @returns {DeclaredModelsConfig}
 */
function applyRunModels(base, absWs) {
  /** @type {any} */
  let doc = null;
  try {
    doc = JSON.parse(fs.readFileSync(path.join(absWs, RESOLVED_MODELS_FILE), 'utf8'));
  } catch {
    return base;
  }
  if (!doc || doc.schemaVersion !== '1.0' || !doc.roles || typeof doc.roles !== 'object') return base;
  const catalog = loadCatalogWithFallback(absWs);
  const label = RESOLVED_MODELS_FILE.replace(/\\/g, '/');
  /** @type {Record<string, DeclaredRoleModel>} */
  const roles = Object.assign(Object.create(null), base.roles);
  let applied = 0;
  for (const [roleName, entry] of Object.entries(doc.roles)) {
    const r = /** @type {any} */ (entry);
    if (!r || typeof r.model !== 'string' || !r.model.trim()) continue;
    const prev = Object.hasOwn(roles, roleName) ? roles[roleName] : null;
    const spec = Object.hasOwn(catalog.roles, roleName) ? catalog.roles[roleName] : null;
    const declaredModel = r.model.trim();
    roles[roleName] = {
      skill: prev ? prev.skill : spec ? spec.skill : 'unknown',
      tier: typeof r.tier === 'string' ? r.tier : prev ? prev.tier : spec ? spec.tier : 'highTier',
      access: prev ? prev.access : spec ? spec.access : 'unknown',
      declaredModel,
      modelSource: `run:${typeof r.source === 'string' ? r.source : 'unknown'}`,
      inheritsSessionModel: declaredModel === 'inherit',
      source: label,
      effort: typeof r.effort === 'string' ? r.effort : null,
      launchModel: typeof r.launchModel === 'string' ? r.launchModel : null,
      budget: prev && prev.budget !== undefined ? prev.budget : catalogRoleBudget(catalog, roleName)
    };
    applied += 1;
  }
  if (applied === 0) return base;
  return { ...base, source: `${base.source} + ${label}`, roles };
}

/**
 * Resolve declared models from `.agents/roles.json`, the `roles.json` of an installed bundle passed with
 * `--plugin-dir`, `agents/*.md`, or presets.
 * @param {string} workspaceDir
 * @param {{ preset?: string, redact?: boolean, homeDir?: string, pluginDirs?: string[] }} [opts]
 * @returns {DeclaredModelsConfig}
 */
function resolveStaticDeclaredModels(workspaceDir, opts = {}) {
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

  // A Claude Code or Antigravity plugin keeps its roles.json at the bundle root, outside the workspace.
  const pluginManifest = (opts.pluginDirs || [])
    .map((dir) => path.join(path.resolve(dir), 'roles.json'))
    .find((file) => fs.existsSync(file));
  const manifests = [
    { file: path.join(absWs, '.agents', 'roles.json'), label: '.agents/roles.json' },
    ...(pluginManifest ? [{ file: pluginManifest, label: '--plugin-dir roles.json' }] : [])
  ];
  const manifest = manifests.find((m) => fs.existsSync(m.file));
  if (manifest) {
    const rolesJsonPath = manifest.file;
    const rolesLabel = manifest.label;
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
        source: rolesLabel,
        budget:
          r.budget !== undefined
            ? normalizeBudget(r.budget, `${rolesLabel} roles.${roleName}.budget`)
            : catalogRoleBudget(catalog, roleName)
      };
    }
    return {
      workspace: formatPath(absWs, opts),
      preset: raw.preset || null,
      source: rolesLabel,
      coordinatorHighTier: {
        declaredModel: String(highModel),
        inheritsSessionModel: String(highModel) === 'inherit',
        source: rolesLabel,
        budget:
          raw.coordinatorBudget !== undefined
            ? normalizeBudget(raw.coordinatorBudget, `${rolesLabel} coordinatorBudget`, { scope: 'coordinator' })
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
    return resolveStaticDeclaredModels(workspaceDir, { ...opts, preset: 'default' });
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
  // Antigravity cuts long arguments in its transcript, which leaves a JSON string without its closing quote.
  if (trimmed.startsWith('"') && /<truncated \d+ bytes>$/.test(trimmed)) {
    return trimmed.slice(1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

/**
 * Activities a model step is attributed to (ADR 003, T1). A step that calls several tools counts once,
 * under the first activity of this list it touched: work that should be delegated ranks above reading.
 */
export const STEP_ACTIVITIES = Object.freeze([
  'delegation',
  'edit',
  'git',
  'command',
  'engine',
  'read',
  'bookkeeping',
  'other',
  'answer'
]);

const DELEGATION_TOOLS = new Set(['agent', 'task', 'sendmessage', 'send_message', 'invoke_subagent']);
const EDIT_TOOLS = new Set([
  'edit', 'write', 'multiedit', 'notebookedit', 'apply_patch',
  'write_file', 'edit_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'
]);
const READ_TOOLS = new Set([
  'read', 'grep', 'glob', 'ls', 'webfetch', 'websearch',
  'read_file', 'view_file', 'list_dir', 'grep_search', 'find_by_name', 'codebase_search', 'view_code_item',
  'read_url_content', 'search_web'
]);
const SHELL_TOOLS = new Set(['bash', 'powershell', 'run_command', 'shell', 'exec_command', 'local_shell']);
const BOOKKEEPING_TOOLS = new Set([
  'todowrite', 'toolsearch', 'skill', 'taskcreate', 'taskupdate', 'tasklist', 'taskget', 'task_boundary',
  'schedulewakeup', 'monitor', 'update_focus', 'update_steps'
]);

/**
 * The outcome of a script call from what the script itself printed: the verdict of `gate.mjs verify`, or the
 * `status` of the JSON output of `ship.mjs` and `doctor.mjs`. It wins over the exit status, which a longer
 * command hides (`gate.mjs verify …; echo $?`, `Push-Location x; node ship.mjs …; Pop-Location`).
 * @param {{ script: string, subcommand: string | null }} call
 * @param {string} output
 * @returns {'ok' | 'error' | null}
 */
export function engineOutputStatus(call, output) {
  if (call.script === 'gate.mjs' && call.subcommand === 'verify') {
    const m = /(?:VERDICT=|"verdict"\s*:\s*")(ALL_LAWS_HOLD|GATE_FAILED)\b/.exec(output);
    return m ? (m[1] === 'ALL_LAWS_HOLD' ? 'ok' : 'error') : null;
  }
  const status = /"status"\s*:\s*"([A-Z_]+)"/.exec(output);
  if (!status) return null;
  if (call.script === 'ship.mjs') return status[1] === 'DONE' ? 'ok' : status[1] === 'REFUSED' || status[1] === 'SPEC_ERROR' ? 'error' : null;
  if (call.script === 'doctor.mjs') {
    if (['OK', 'OK_HARNESS_NOT_DETECTED', 'RUN_ENDED'].includes(status[1])) return 'ok';
    return ['CONFIG_ERROR', 'INVALID_BUNDLE', 'HARNESS_MISMATCH'].includes(status[1]) ? 'error' : null;
  }
  return null;
}

/** Zero-token deterministic scripts shipped with the skills (ADR 003, T3). */
export const ENGINE_SCRIPTS = Object.freeze(['doctor.mjs', 'ship.mjs', 'gate.mjs', 'audit-scan.mjs', 'facts.mjs', 'telemetry.mjs', 'repo-map.mjs']);
/** Subcommands each zero-token script accepts; any other word after the script name is not a subcommand. */
const ENGINE_SUBCOMMANDS = Object.freeze({
  'doctor.mjs': [],
  'ship.mjs': ['branch', 'commit', 'push', 'pr', 'ship', 'merge-worktree'],
  'gate.mjs': ['init-laws', 'verify', 'check-receipt', 'profiles'],
  'audit-scan.mjs': ['preflight', 'scan', 'facts', 'bundle', 'validate-verdicts', 'blueprint'],
  'facts.mjs': [],
  'telemetry.mjs': ['report', 'models', 'tokens'],
  'repo-map.mjs': []
});
const ENGINE_RUN_RE =
  /^(?:node|node\.exe)\s+(?:"[^"]*?\b(doctor|ship|gate|audit-scan|facts|telemetry|repo-map)\.mjs"|'[^']*?\b(doctor|ship|gate|audit-scan|facts|telemetry|repo-map)\.mjs'|\S*?\b(doctor|ship|gate|audit-scan|facts|telemetry|repo-map)\.mjs)(?=\s|$)(?:\s+(\S+))?/;

/**
 * Split a shell command into its segments (`&&`, `||`, `;`, `|`, newlines), without variable assignments.
 * @param {string} command
 */
function commandSegments(command) {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((seg) => seg.trim())
    .filter(Boolean)
    .filter((seg) => !/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)$/.test(seg));
}

/**
 * Substitute simple shell variables (`S="…/ship.mjs"; node "$S" commit`) so a script path kept in a variable
 * is still recognized. Assignments are applied in order, so one variable can build on another.
 * @param {string} command
 */
function expandShellVariables(command) {
  /** @type {Map<string, string>} */
  const vars = new Map();
  const substitute = (/** @type {string} */ text) =>
    text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (whole, a, b) => {
      const name = a || b;
      return vars.has(name) ? /** @type {string} */ (vars.get(name)) : whole;
    });
  for (const m of command.matchAll(/(?:^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|[^\s;&|]+)/g)) {
    const raw = m[2].replace(/^["']|["']$/g, '');
    vars.set(m[1], substitute(raw));
  }
  return vars.size > 0 ? substitute(command) : command;
}

/**
 * Zero-token script runs inside one shell command, in order. Only a segment that runs `node` on the script
 * counts: a path mentioned in `git diff`, a test file list or a heredoc does not. The subcommand is the next
 * word only when the script accepts it.
 * @param {string} command
 * @returns {Array<{ script: string, subcommand: string | null }>}
 */
export function engineCallsFromCommand(command) {
  /** @type {Array<{ script: string, subcommand: string | null }>} */
  const calls = [];
  if (typeof command !== 'string') return calls;
  for (const seg of commandSegments(expandShellVariables(command))) {
    const m = ENGINE_RUN_RE.exec(seg.replace(/^[{(]\s*/, ''));
    if (!m) continue;
    const script = `${m[1] || m[2] || m[3]}.mjs`;
    const known = Object.hasOwn(ENGINE_SUBCOMMANDS, script) ? ENGINE_SUBCOMMANDS[script] : [];
    calls.push({ script, subcommand: m[4] && known.includes(m[4]) ? m[4] : null });
  }
  return calls;
}

/**
 * Activity of one tool call. Shell commands are split into git/PR work, zero-token engine runs, and other commands.
 * Writing a file under `.bibman/` (the inputs of zero-token scripts, such as bundle requests and verdict files,
 * and subagent detail reports) counts as engine work, not as an edit of the project.
 * @param {string} toolName
 * @param {string | null} [command] the shell command, for shell tools
 * @param {string | null} [filePath] the target file, for edit tools
 * @returns {string} one of STEP_ACTIVITIES
 */
export function classifyToolCall(toolName, command = null, filePath = null) {
  const name = String(toolName || '').trim().toLowerCase();
  if (DELEGATION_TOOLS.has(name)) return 'delegation';
  if (EDIT_TOOLS.has(name)) {
    return /(?:^|[\\/])\.bibman[\\/]/.test(String(filePath || '')) ? 'engine' : 'edit';
  }
  if (SHELL_TOOLS.has(name)) {
    const cmd = String(command || '');
    if (/(?:^|[\s;&|(])(?:git|gh)\s/.test(cmd)) return 'git';
    if (engineCallsFromCommand(cmd).length > 0 && !hasNonEngineCommand(cmd)) return 'engine';
    return 'command';
  }
  if (READ_TOOLS.has(name)) return 'read';
  if (BOOKKEEPING_TOOLS.has(name) || name.startsWith('mcp__ccd_')) return 'bookkeeping';
  if (name === 'subagenthandback') return 'answer';
  return 'other';
}

/**
 * True when a shell command does more than run zero-token scripts: each `&&`, `;` or `|` segment that runs
 * a program other than an engine (or a harmless helper) counts. Variable assignments and `cd` are ignored.
 * @param {string} cmd
 */
function hasNonEngineCommand(cmd) {
  return commandSegments(cmd).some((seg) => {
    // Output filters after a pipe (head, tail, grep) and cd/Set-Location/export/set/echo do not count as other commands.
    if (/^(?:cd|Set-Location|Push-Location|Pop-Location|export|set|echo|head|tail|grep|sort|uniq|wc|cat)\b/i.test(seg)) return false;
    return engineCallsFromCommand(seg).length === 0;
  });
}

/**
 * Activity of one step from all the tools it called (none means the step only answered).
 * @param {string[]} activities
 */
export function stepActivity(activities) {
  if (activities.length === 0) return 'answer';
  for (const a of STEP_ACTIVITIES) {
    if (activities.includes(a)) return a;
  }
  return 'other';
}

const VERDICT_RE =
  /(?:Verdict|Veredicto)\W{0,6}(APPROVE|CHANGES(?:_| )REQUESTED|PASS|FAIL|SEALED|REJECTED|ALL_LAWS_HOLD|GATE_FAILED|CLEAN|FINDINGS_CONFIRMED)\b/gi;

/**
 * Verdict and findings by severity from a subagent's final message (reviewer, verifier and auditor formats).
 * @param {string | null} text
 * @returns {{ verdict: string, findings: { critical: number, high: number, medium: number, low: number } } | null}
 */
export function parseRunOutcome(text) {
  if (typeof text !== 'string' || !text) return null;
  let verdict = null;
  // `VERDICT=…` is gate output quoted in a report (an earlier attempt, say): the report's own verdict wins.
  const found = Array.from(text.matchAll(VERDICT_RE));
  const own = found.filter((m) => !/^verdict=/i.test(m[0]));
  for (const m of own.length > 0 ? own : found) verdict = m[1].toUpperCase().replace(' ', '_');
  if (!verdict) return null;
  // A finding is either tagged `[High]` (the reviewer template) or a bullet that opens with the severity,
  // such as `- **Medium:** …` or `- Bajo: …`, in English or Spanish.
  /** @param {string} names */
  const count = (names) => {
    const tag = new RegExp(`\\[(?:${names})\\]`, 'gi');
    const bullet = new RegExp(`^\\s*(?:[-*]|\\d+\\.)\\s*\\**\\s*(?:${names})\\s*\\**\\s*[:\u2014\u2013-]`, 'i');
    return text.split(/\r?\n/).reduce((n, line) => n + ((line.match(tag) || []).length || (bullet.test(line) ? 1 : 0)), 0);
  };
  return {
    verdict,
    findings: {
      critical: count('Critical|Cr[ií]tico|Cr[ií]tica'),
      high: count('High|Alto|Alta'),
      medium: count('Medium|Medio|Media'),
      low: count('Low|Bajo|Baja')
    }
  };
}

/**
 * Skills named in one transcript line: a Skill tool call, or a slash command in a user message.
 * @param {unknown} content
 * @returns {string[]} bare skill names (plugin prefix removed)
 */
function skillsFromUserContent(content) {
  const texts = typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text)
      : [];
  /** @type {string[]} */
  const found = [];
  for (const t of texts) {
    for (const m of t.matchAll(/<command-name>\/?([^<\s]+)<\/command-name>/g)) found.push(bareName(m[1]));
  }
  return found;
}

/** @param {string} name */
function bareName(name) {
  const trimmed = String(name).trim().replace(/^\//, '');
  return trimmed.slice(trimmed.lastIndexOf(':') + 1);
}

/**
 * Remove control characters from a label printed in the human report, so transcript text cannot forge
 * report lines or send terminal escape sequences (the JSON output escapes them already).
 * @param {unknown} value
 */
export function sanitizeLabel(value) {
  // eslint-disable-next-line no-control-regex
  return String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
}

const READ_TOOL_NAMES = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead']);
const HOOK_DENIAL_RE = /PreToolUse:[A-Za-z_]+ hook|tool call denied by pre-tool hook/i;
const AGY_SKILL_PROMPT_RE = /(?:^|[\s>])\/(orchestrator|proofstack|security-audit|telemetry)(?=\s|$)/gi;
const AGY_SKILL_FILE_RE = /(?:^|[\\/])skills[\\/](orchestrator|proofstack|security-audit|telemetry)[\\/]SKILL\.md$/i;

/**
 * Text of a tool_result block's content (string, or an array of text blocks).
 * @param {unknown} content
 */
function toolResultText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((b) => (b && typeof b === 'object' && typeof b.text === 'string' ? b.text : '')).join('\n');
  }
  return '';
}

/**
 * True when a coordinator read targets the project (the session folder) rather than the plugin's own files
 * or the `.bibman/` scratch folder. A read tool with no path (Grep and Glob default to the session folder)
 * reads the project.
 * @param {string | null} target
 * @param {string | null} cwd
 */
export function isProjectRead(target, cwd) {
  const norm = (/** @type {string} */ p) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (!target) return true;
  const t = norm(target);
  if (/(?:^|\/)\.bibman(?:\/|$)/.test(t)) return false;
  const absolute = /^(?:[a-z]:)?\//.test(t);
  if (!absolute) return true;
  return cwd ? t === norm(cwd) || t.startsWith(`${norm(cwd)}/`) : false;
}

/** @returns {Record<string, { steps: number, newTokens: number }>} */
function emptyActivities() {
  /** @type {Record<string, { steps: number, newTokens: number }>} */
  const out = Object.create(null);
  return out;
}

/**
 * @param {Record<string, { steps: number, newTokens: number }>} dst
 * @param {string} activity
 * @param {number} newTokens
 */
function addActivity(dst, activity, newTokens) {
  if (!Object.hasOwn(dst, activity)) dst[activity] = { steps: 0, newTokens: 0 };
  dst[activity].steps += 1;
  dst[activity].newTokens += newTokens;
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
 *   usageByModel: Record<string, TokenUsage>,
 *   contextPerStep: number[],
 *   subagentCalls: Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean }>,
 *   activities: Record<string, { steps: number, newTokens: number }>,
 *   toolCalls: Record<string, number>,
 *   blockedCalls: Record<string, number>,
 *   projectReads: number,
 *   engineCalls: Array<{ script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown' }>,
 *   skillsInvoked: string[],
 *   outcome: ReturnType<typeof parseRunOutcome>
 * }}
 */
export function parseSingleTranscript(rawContent, filePath) {
  const usage = emptyUsage();
  /** @type {Set<string>} */
  const models = new Set();
  let steps = 0;
  /** @type {Record<string, TokenUsage>} Usage per model (unknown model keyed as ""), for cost estimates. */
  const usageByModel = Object.create(null);
  /** @type {number[]} Prompt context (input + cache read + cache write) of each step, in order. */
  const contextPerStep = [];
  /**
   * Record one model step: totals, per-model usage, and its context size.
   * @param {string | null} model
   * @param {Partial<TokenUsage>} delta
   */
  const recordStep = (model, delta) => {
    addUsage(usage, delta);
    const key = model || '';
    if (!Object.hasOwn(usageByModel, key)) usageByModel[key] = emptyUsage();
    addUsage(usageByModel[key], delta);
    contextPerStep.push(
      Number(delta.inputTokens || 0) + Number(delta.cacheReadTokens || 0) + Number(delta.cacheWriteTokens || 0)
    );
  };
  let harness = 'unknown';
  /** @type {Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean }>} */
  const subagentCalls = [];
  /** Steps and new tokens per activity (Claude Code and Antigravity, which record tool calls per step). */
  const activities = emptyActivities();
  /**
   * Tool calls per activity. A step that launches a subagent and runs a command counts once in `activities`
   * (as delegation), but both calls count here, so scope checks miss nothing.
   * @type {Record<string, number>}
   */
  const toolCalls = Object.create(null);
  /** @type {Record<string, number>} Calls denied by a PreToolUse hook, per activity: attempted, never executed. */
  const blockedCalls = Object.create(null);
  /** Executed reads of project files (not the plugin's files, not `.bibman/`), for the coordinator scope check. */
  let projectReads = 0;
  const countCall = (/** @type {string} */ activity) => {
    toolCalls[activity] = (Object.hasOwn(toolCalls, activity) ? toolCalls[activity] : 0) + 1;
  };
  /** @type {Array<{ script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown', toolUseId?: string | null, outputId?: string | null }>} */
  const engineCalls = [];
  /** @type {Set<string>} */
  const skillsInvoked = new Set();
  /** @type {string | null} Text of the last model message that had text: a subagent's final report. */
  let finalText = null;
  /** @type {string | null} The last message an Antigravity subagent sent to its coordinator: its report. */
  let sentText = null;
  const result = () => ({
    harness,
    observedModels: Array.from(models),
    steps,
    usage,
    usageByModel,
    contextPerStep,
    subagentCalls,
    activities,
    toolCalls,
    blockedCalls,
    projectReads,
    engineCalls: engineCalls.map(({ script, subcommand, status }) => ({ script, subcommand, status })),
    skillsInvoked: Array.from(skillsInvoked),
    // A subagent may close with a sentence after sending its report: the report holds the verdict.
    outcome: parseRunOutcome(finalText) || parseRunOutcome(sentText)
  });

  const trimmed = rawContent.trim();
  if (!trimmed) {
    return result();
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
            const gModel = typeof msg.model === 'string' && msg.model.trim() ? msg.model.trim() : null;
            if (gModel) models.add(gModel);
            const t = msg.tokens || {};
            recordStep(gModel, {
              inputTokens: Number(t.input || 0),
              cacheReadTokens: Number(t.cached || 0),
              outputTokens: Number(t.output || 0),
              thinkingTokens: Number(t.thoughts || 0)
            });
          }
        }
        return result();
      }
    } catch {
      // Not a single JSON object; proceed as JSONL
    }
  }

  const lines = trimmed.split(/\r?\n/);
  /** @type {Array<{ act: string, subagentCall: { agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean } | null, exactEngineCall: { script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown', toolUseId?: string | null } | null, outputEngineCall: { script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown' } | null }>} */
  const pendingAgyTools = [];

  /**
   * Claude Code emits multiple JSONL lines with the same `message.id` as content streams.
   * Deduplicate usage by message ID while keeping maximum observed token counts per message.
   * @type {Map<string, { model: string | null, input: number, cr: number, cw: number, out: number, tools: Map<string, string>, reads: Set<string>, text: string | null }>}
   */
  const claudeMessages = new Map();
  let claudeAnonIdx = 0;
  /** @type {Map<string, { agentId: string | null, isError: boolean, blocked: boolean, text: string }>} Claude Code tool results keyed by tool_use_id. */
  const claudeToolResults = new Map();
  /** @type {string | null} The session folder, from the first transcript line that records one. */
  let sessionCwd = null;

  let prevCodexTotals = { input: 0, cached: 0, output: 0, reasoning: 0 };
  /** @type {string | null} */
  let codexModel = null;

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
    if (sessionCwd === null && typeof obj.cwd === 'string' && obj.cwd) sessionCwd = obj.cwd;

    // 1. Antigravity transcript.jsonl
    if (typeof obj.step_index === 'number' && typeof obj.type === 'string') {
      harness = 'antigravity';
      if (obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
        for (const m of obj.content.matchAll(AGY_SKILL_PROMPT_RE)) skillsInvoked.add(m[1].toLowerCase());
      } else if (obj.type === 'PLANNER_RESPONSE') {
        pendingAgyTools.length = 0;
        steps += 1;
        const aModel = typeof obj.model === 'string' && obj.model.trim() ? obj.model.trim() : null;
        if (aModel) models.add(aModel);
        if (typeof obj.content === 'string' && obj.content.trim()) finalText = obj.content;
        recordStep(aModel, {
          inputTokens: Number(obj.input_tokens || 0),
          cacheReadTokens: Number(obj.cache_read_tokens || 0),
          cacheWriteTokens: Number(obj.cache_creation_tokens || 0),
          outputTokens: Number(obj.output_tokens || 0),
          thinkingTokens: Number(obj.thinking_tokens || 0)
        });
        /** @type {string[]} */
        const stepActs = [];
        if (Array.isArray(obj.tool_calls)) {
          for (const tc of obj.tool_calls) {
            if (!tc || typeof tc.name !== 'string') continue;
            const args = tc.args && typeof tc.args === 'object' ? tc.args : {};
            const cmd = unwrapArgString(args.CommandLine) || unwrapArgString(args.command) || unwrapArgString(args.Command);
            const target =
              unwrapArgString(args.Path) ||
              unwrapArgString(args.TargetFile) ||
              unwrapArgString(args.AbsolutePath) ||
              unwrapArgString(args.path);
            const act = classifyToolCall(tc.name, cmd, target);
            stepActs.push(act);
            countCall(act);
            if ((tc.name === 'read_file' || tc.name === 'view_file') && target) {
              const sm = AGY_SKILL_FILE_RE.exec(target);
              if (sm) skillsInvoked.add(sm[1].toLowerCase());
            }
            if (tc.name === 'send_message') {
              const msg = unwrapArgString(args.Message);
              if (msg) {
                finalText = msg;
                sentText = msg;
              }
            }
            /** @type {{ script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown', toolUseId?: string | null } | null} */
            let exactEngineCall = null;
            /** @type {{ script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown' } | null} */
            let outputEngineCall = null;
            if (cmd) {
              const found = engineCallsFromCommand(cmd);
              const exact = found.length === 1 && !hasNonEngineCommand(cmd);
              for (const c of found) {
                /** @type {{ script: string, subcommand: string | null, status: 'ok' | 'error' | 'unknown', toolUseId?: string | null }} */
                const rec = { ...c, status: 'unknown' };
                engineCalls.push(rec);
                if (exact) exactEngineCall = rec;
                if (found.length === 1) outputEngineCall = rec;
              }
            }
            let subagentCall = null;
            if (tc.name === 'invoke_subagent' && tc.args) {
              subagentCall = {
                agentType: unwrapArgString(tc.args.TypeName) || 'subagent',
                roleLabel: unwrapArgString(tc.args.Role),
                requestedModel: unwrapArgString(tc.args.Model),
                childConversationId: null
              };
              subagentCalls.push(subagentCall);
            }
            pendingAgyTools.push({ act, subagentCall, exactEngineCall, outputEngineCall });
          }
        }
        addActivity(
          activities,
          stepActivity(stepActs),
          Number(obj.input_tokens || 0) + Number(obj.cache_creation_tokens || 0) + Number(obj.output_tokens || 0) + Number(obj.thinking_tokens || 0)
        );
      } else if (obj.type === 'GENERIC' && typeof obj.content === 'string') {
        const pending = pendingAgyTools.shift();
        if (pending) {
          if (HOOK_DENIAL_RE.test(obj.content)) {
            if (toolCalls[pending.act] > 0) toolCalls[pending.act] -= 1;
            blockedCalls[pending.act] = (blockedCalls[pending.act] || 0) + 1;
            if (pending.subagentCall) {
              pending.subagentCall.blockedByHook = true;
              pending.subagentCall.launchError = true;
            }
          } else if (pending.subagentCall) {
            const idMatch =
              /conversationId["'\s:=]+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(
                obj.content
              );
            if (idMatch) {
              pending.subagentCall.childConversationId = idMatch[1];
            } else if (/Encountered error/i.test(obj.content)) {
              pending.subagentCall.launchError = true;
            }
          } else if (pending.outputEngineCall) {
            const exitMatch = pending.exactEngineCall ? /Command exited with code (\d+)/.exec(obj.content) : null;
            if (exitMatch) pending.outputEngineCall.status = exitMatch[1] === '0' ? 'ok' : 'error';
            const printed = engineOutputStatus(pending.outputEngineCall, obj.content);
            if (printed) pending.outputEngineCall.status = printed;
          }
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
      const prev = claudeMessages.get(msgId) || { model: null, input: 0, cr: 0, cw: 0, out: 0, tools: new Map(), reads: new Set(), text: null };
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
        out: Math.max(prev.out, Number(u.output_tokens || 0)),
        tools: prev.tools,
        reads: prev.reads,
        text: prev.text
      });
      const entry = /** @type {NonNullable<ReturnType<typeof claudeMessages.get>>} */ (claudeMessages.get(msgId));

      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block && block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
            entry.text = block.text;
            finalText = block.text;
          }
          if (block && block.type === 'tool_use' && typeof block.name === 'string') {
            const blockId = typeof block.id === 'string' ? block.id : `__tool_${entry.tools.size}`;
            const inp = block.input && typeof block.input === 'object' ? block.input : {};
            const cmd = typeof inp.command === 'string' ? inp.command : null;
            const filePath = typeof inp.file_path === 'string' ? inp.file_path : typeof inp.notebook_path === 'string' ? inp.notebook_path : null;
            if (!entry.tools.has(blockId)) {
              entry.tools.set(blockId, classifyToolCall(block.name, cmd, filePath));
              if (READ_TOOL_NAMES.has(block.name)) {
                const target = filePath || (typeof inp.path === 'string' && inp.path ? inp.path : null);
                if (isProjectRead(target, sessionCwd)) entry.reads.add(blockId);
              }
              if (cmd) {
                const found = engineCallsFromCommand(cmd);
                // The exit status belongs to the whole command: it describes a script only when the command ran
                // that one script and nothing else (output filters aside).
                const exact = found.length === 1 && !hasNonEngineCommand(cmd);
                for (const c of found) engineCalls.push({ ...c, status: 'unknown', toolUseId: exact ? blockId : null, outputId: found.length === 1 ? blockId : null });
              }
              if (block.name === 'Skill' && typeof inp.skill === 'string') skillsInvoked.add(bareName(inp.skill));
              // Claude Code subagents can deliver their final report through a hand-back tool instead of text.
              if (block.name === 'SubagentHandback' && typeof inp.message === 'string' && inp.message.trim()) {
                finalText = inp.message;
              }
            }
          }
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

    if (obj.type === 'user' && obj.message) {
      for (const skill of skillsFromUserContent(obj.message.content)) skillsInvoked.add(skill);
    }
    // Claude Code tool results: map each Agent/Task launch to its agentId, or flag a failed launch.
    if (obj.type === 'user' && obj.message && Array.isArray(obj.message.content)) {
      for (const block of obj.message.content) {
        if (!block || block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
        const tur = obj.toolUseResult;
        const agentId =
          tur && typeof tur === 'object' && typeof tur.agentId === 'string' && tur.agentId ? tur.agentId : null;
        const isError = block.is_error === true;
        // A call denied by a PreToolUse hook (such as the Bibman run guard) was never executed.
        const text = toolResultText(block.content);
        const blocked = isError && HOOK_DENIAL_RE.test(text);
        claudeToolResults.set(block.tool_use_id, { agentId, isError, blocked, text });
      }
      continue;
    }

    // 3. Codex CLI rollout-*.jsonl
    if (obj.type === 'turn_context' && obj.payload && typeof obj.payload === 'object') {
      harness = 'codex';
      if (typeof obj.payload.model === 'string' && obj.payload.model.trim()) {
        codexModel = obj.payload.model.trim();
        models.add(codexModel);
      }
      continue;
    }
    if (obj.type === 'event_msg' && obj.payload && obj.payload.type === 'token_count') {
      harness = 'codex';
      steps += 1;
      const info = obj.payload.info || {};
      if (info.last_token_usage && typeof info.last_token_usage === 'object') {
        const last = info.last_token_usage;
        recordStep(codexModel, {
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
        recordStep(codexModel, {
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
        call.blockedByHook = result.blocked;
      }
    }
    steps = claudeMessages.size;
    for (const entry of claudeMessages.values()) {
      if (entry.model) models.add(entry.model);
      recordStep(entry.model, {
        inputTokens: entry.input,
        cacheReadTokens: entry.cr,
        cacheWriteTokens: entry.cw,
        outputTokens: entry.out
      });
      addActivity(activities, stepActivity(Array.from(entry.tools.values())), entry.input + entry.cw + entry.out);
      for (const [id, act] of entry.tools) {
        const res = claudeToolResults.get(id);
        if (res && res.blocked) {
          blockedCalls[act] = (Object.hasOwn(blockedCalls, act) ? blockedCalls[act] : 0) + 1;
          continue;
        }
        countCall(act);
        if (entry.reads.has(id)) projectReads += 1;
      }
    }
    for (const call of engineCalls) {
      const res = call.toolUseId ? claudeToolResults.get(call.toolUseId) : undefined;
      if (res) call.status = res.isError ? 'error' : 'ok';
      const out = call.outputId ? claudeToolResults.get(call.outputId) : undefined;
      const verdict = out && !out.blocked ? engineOutputStatus(call, out.text) : null;
      if (verdict) call.status = verdict;
    }
  }

  return result();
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
 * @param {Array<{ agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean }>} calls
 * @param {string[]} childFiles
 * @param {{ transcriptsResolved?: boolean }} [opts]
 * @returns {{ runs: Array<{ call: { agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean }, childFile: string | null }>, failedLaunches: Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'blocked-by-hook' | 'no-transcript', toolUseId: string | null }> }}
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
  /** @type {Array<{ call: { agentType: string, roleLabel: string | null, requestedModel: string | null, childConversationId: string | null, toolUseId?: string | null, agentId?: string | null, launchError?: boolean, blockedByHook?: boolean }, childFile: string | null }>} */
  const runs = [];
  /** @type {Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'blocked-by-hook' | 'no-transcript' }>} */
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
      failedLaunches.push({
        agentType: call.agentType,
        roleLabel: call.roleLabel,
        reason: call.blockedByHook ? 'blocked-by-hook' : 'launch-error',
        toolUseId: call.toolUseId || null
      });
      continue;
    }
    if (!childFile && call.agentId && transcriptsResolved) {
      failedLaunches.push({ agentType: call.agentType, roleLabel: call.roleLabel, reason: 'no-transcript', toolUseId: call.toolUseId || null });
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
 * @param {{ followSubagents?: boolean, pricing?: PriceTable, redact?: boolean, homeDir?: string }} [opts]
 * @returns {ObservedTranscriptTree}
 */
export function parseTranscriptTree(transcriptPaths, opts = {}) {
  const followSubagents = opts.followSubagents !== false;
  const pricing = opts.pricing || loadPricing();
  const coordinatorUsage = emptyUsage();
  /** @type {Record<string, TokenUsage>} */
  const coordinatorByModel = Object.create(null);
  /** @type {number[]} */
  const coordinatorContext = [];
  /**
   * @param {Record<string, TokenUsage>} dst
   * @param {Record<string, TokenUsage>} src
   */
  const mergeByModel = (dst, src) => {
    for (const [m, u] of Object.entries(src)) {
      if (!Object.hasOwn(dst, m)) dst[m] = emptyUsage();
      addUsage(dst[m], u);
    }
  };
  let coordinatorSteps = 0;
  /** @type {Set<string>} */
  const coordinatorModels = new Set();
  /** @type {Set<string>} */
  const harnessesDetected = new Set();
  /** @type {string[]} */
  const transcriptsAnalyzed = [];
  /** @type {ObservedSubagentRun[]} */
  const subagents = [];
  /** @type {Array<{ agentType: string, roleLabel: string | null, reason: 'launch-error' | 'blocked-by-hook' | 'no-transcript' }>} */
  const failedLaunches = [];
  const coordinatorActivities = emptyActivities();
  /** @type {Record<string, number>} */
  const coordinatorToolCalls = Object.create(null);
  /** @type {Record<string, number>} */
  const coordinatorBlockedCalls = Object.create(null);
  let coordinatorProjectReads = 0;
  /** @type {Array<{ script: string, subcommand: string | null, status: string }>} */
  const coordinatorEngineCalls = [];
  /** @type {Set<string>} */
  const skillsInvoked = new Set();
  /** @type {Array<{ agentType: string, roleLabel: string | null, launchError: boolean, toolUseId?: string | null }>} Subagent launches in order. */
  const launches = [];
  /**
   * @param {Record<string, { steps: number, newTokens: number }>} dst
   * @param {Record<string, { steps: number, newTokens: number }>} src
   */
  const mergeActivities = (dst, src) => {
    for (const [a, v] of Object.entries(src)) {
      if (!Object.hasOwn(dst, a)) dst[a] = { steps: 0, newTokens: 0 };
      dst[a].steps += v.steps;
      dst[a].newTokens += v.newTokens;
    }
  };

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
    mergeByModel(coordinatorByModel, parsed.usageByModel);
    coordinatorContext.push(...parsed.contextPerStep);
    mergeActivities(coordinatorActivities, parsed.activities);
    for (const [a, n] of Object.entries(parsed.toolCalls)) {
      coordinatorToolCalls[a] = (Object.hasOwn(coordinatorToolCalls, a) ? coordinatorToolCalls[a] : 0) + n;
    }
    for (const [a, n] of Object.entries(parsed.blockedCalls)) {
      coordinatorBlockedCalls[a] = (Object.hasOwn(coordinatorBlockedCalls, a) ? coordinatorBlockedCalls[a] : 0) + n;
    }
    coordinatorProjectReads += parsed.projectReads;
    coordinatorEngineCalls.push(...parsed.engineCalls);
    for (const skill of parsed.skillsInvoked) skillsInvoked.add(skill);
    for (const call of parsed.subagentCalls) {
      launches.push({
        agentType: call.agentType,
        roleLabel: call.roleLabel,
        launchError: call.launchError === true,
        toolUseId: call.toolUseId || null
      });
    }

    if (parsed.harness === 'antigravity') {
      for (const call of parsed.subagentCalls) {
        if (call.blockedByHook || call.launchError) {
          failedLaunches.push({
            agentType: call.agentType,
            roleLabel: call.roleLabel,
            reason: call.blockedByHook ? 'blocked-by-hook' : 'launch-error'
          });
          continue;
        }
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
            subRun.usageByModel = childParsed.usageByModel;
            subRun.contextPerStep = childParsed.contextPerStep;
            subRun.activities = childParsed.activities;
            subRun.toolCalls = childParsed.toolCalls;
            subRun.engineCalls = childParsed.engineCalls;
            subRun.outcome = childParsed.outcome;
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
      for (const failed of matched.failedLaunches) {
        failedLaunches.push({ agentType: failed.agentType, roleLabel: failed.roleLabel, reason: failed.reason });
        // A launch that left no transcript never ran: it is not part of the launch timeline.
        for (const l of launches) if (failed.toolUseId && l.toolUseId === failed.toolUseId) l.launchError = true;
      }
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
          subRun.usageByModel = childParsed.usageByModel;
          subRun.contextPerStep = childParsed.contextPerStep;
          subRun.activities = childParsed.activities;
          subRun.toolCalls = childParsed.toolCalls;
          subRun.engineCalls = childParsed.engineCalls;
          subRun.outcome = childParsed.outcome;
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

  const coordinatorRun = {
    observedModels: Array.from(coordinatorModels),
    steps: coordinatorSteps,
    usage: coordinatorUsage,
    usageByModel: coordinatorByModel,
    contextPerStep: coordinatorContext,
    activities: coordinatorActivities,
    toolCalls: coordinatorToolCalls,
    blockedCalls: coordinatorBlockedCalls,
    projectReads: coordinatorProjectReads,
    engineCalls: coordinatorEngineCalls,
    skillsInvoked: Array.from(skillsInvoked),
    launches
  };
  const coordinator = { ...coordinatorRun, ...runCostFields(coordinatorRun, pricing) };
  const pricedSubagents = subagents.map((sub) => ({ ...sub, ...runCostFields(sub, pricing) }));

  // Session cost is known only when every run is priced; one unpriced model makes it null, never partial.
  const allRuns = [coordinator, ...pricedSubagents].filter((r) => r.usage.totalTokens > 0);
  const unpricedModels = Array.from(new Set(allRuns.flatMap((r) => r.unpricedModels)));
  const estimatedCostUsd =
    unpricedModels.length > 0
      ? null
      : Math.round(allRuns.reduce((sum, r) => sum + (r.estimatedCostUsd || 0), 0) * 10000) / 10000;

  return {
    transcriptsAnalyzed,
    harnessesDetected: Array.from(harnessesDetected),
    coordinator,
    subagents: pricedSubagents,
    failedLaunches,
    totals: {
      coordinatorTokens,
      subagentTokens,
      grandTotalTokens,
      newTokens,
      cacheReadTokens: allCacheReads,
      estimatedCostUsd,
      unpricedModels,
      pricingAsOf: pricing.asOf || null,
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
 * @param {{ steps: number, usage: TokenUsage, usageByModel?: Record<string, TokenUsage>, contextPerStep?: number[] } | null} run
 * @param {PriceTable} pricing
 */
function budgetFields(budget, run, pricing) {
  const verdict = evaluateBudget(budget, run, { pricing });
  return {
    budget: budget || null,
    budgetStatus: verdict.status,
    avgContextTokens: verdict.avgContextTokens,
    newTokens: verdict.newTokens,
    estimatedCostUsd: verdict.estimatedCostUsd,
    unpricedModels: verdict.unpricedModels,
    baselineContextTokens: verdict.baselineContextTokens,
    overheadAboveBaselineTokens: verdict.overheadAboveBaselineTokens,
    budgetBreaches: verdict.breaches,
    budgetWarnings: verdict.warnings,
    deprecatedBudgetKeys: verdict.deprecatedKeys
  };
}

/**
 * Reconcile declared role/coordinator models against observed transcript execution.
 * @param {DeclaredModelsConfig} declared
 * @param {ObservedTranscriptTree | null} observed
 * @param {{ pricing?: PriceTable }} [opts]
 */
export function reconcileModels(declared, observed, opts = {}) {
  const pricing = opts.pricing || loadPricing();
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
      ...budgetFields(roleSpec ? roleSpec.budget : null, sub, pricing)
    };
  });

  return {
    coordinator: {
      role: 'High-Tier Coordinator',
      declaredModel: coordDeclared,
      observedModels: coordObserved,
      resolvedModel: coordObserved.length > 0 ? coordObserved[0] : null,
      status: coordStatus,
      ...budgetFields(declared.coordinatorHighTier.budget, observed ? observed.coordinator : null, pricing)
    },
    subagentInvocations
  };
}

/** Skills whose coordinator is bound by the scope rules of ADR 003. */
export const WORKFLOW_SKILLS = Object.freeze(['orchestrator', 'proofstack', 'security-audit']);

/**
 * Zero-token calls each workflow skill is expected to make (ADR 003, T3): the doctor preflight for all three,
 * plus each skill's own engine.
 * @type {Readonly<Record<string, ReadonlyArray<{ script: string, subcommand: string | null }>>>}
 */
export const EXPECTED_ENGINE_CALLS = Object.freeze({
  orchestrator: [{ script: 'doctor.mjs', subcommand: null }],
  'security-audit': [
    { script: 'doctor.mjs', subcommand: null },
    { script: 'audit-scan.mjs', subcommand: 'preflight' }
  ],
  proofstack: [
    { script: 'doctor.mjs', subcommand: null },
    { script: 'gate.mjs', subcommand: 'verify' },
    { script: 'gate.mjs', subcommand: 'check-receipt' }
  ]
});

const REVIEW_ROLES = new Set(['reviewer', 'formal-auditor']);
const WORK_ROLES = new Set(['implementer', 'worker-lite']);
const FIX_LABEL_RE = /\b(?:fix|fixes|remediat\w*|corrige\w*|arregl\w*)\b/i;

/**
 * Kind of a launch for the quality signals. Declared roles are used as they are; a `general-purpose`
 * launch is guessed from its description, since that is all the transcript says about it. Implementation
 * counts as a fix only when its description says so: the transcript does not otherwise tell a fix from new work.
 * @param {string} agentType
 * @param {string | null} roleLabel
 * @returns {'review' | 'fix' | 'work' | 'other'}
 */
function launchKind(agentType, roleLabel) {
  const role = bareName(agentType);
  const label = String(roleLabel || '');
  if (REVIEW_ROLES.has(role) || (role === 'general-purpose' && /review/i.test(label))) return 'review';
  const implementsWork = WORK_ROLES.has(role) || (role === 'general-purpose' && !/verif|explor|audit|scout|research/i.test(label));
  if (!implementsWork) return 'other';
  return FIX_LABEL_RE.test(label) ? 'fix' : 'work';
}

/**
 * Workflow signals derived from an observed transcript tree (ADR 003): steps and new tokens per activity,
 * scope warnings, zero-token engine calls against what each skill expects, and basic quality signals.
 * @param {DeclaredModelsConfig} declared
 * @param {ObservedTranscriptTree | null} observed
 */
export function analyzeWorkflow(declared, observed) {
  if (!observed) return null;
  const coord = observed.coordinator;
  const skillsInvoked = coord.skillsInvoked || [];
  const workflowSkills = skillsInvoked.filter((s) => WORKFLOW_SKILLS.includes(s));
  const bound = workflowSkills.length > 0;

  /** @type {Array<{ code: string, run: string, count?: number, detail: string }>} */
  const scopeWarnings = [];
  if (bound) {
    // Counted per tool call, not per step: a command run in the same step as a launch still counts.
    const calls = coord.toolCalls || {};
    const callsOf = (/** @type {string} */ a) => (Object.hasOwn(calls, a) ? calls[a] : 0);
    if (callsOf('edit') > 0) {
      scopeWarnings.push({ code: 'COORDINATOR_EDITS', run: 'coordinator', count: callsOf('edit'), detail: 'edits belong to a subagent' });
    }
    if (callsOf('git') > 0) {
      scopeWarnings.push({ code: 'COORDINATOR_GIT', run: 'coordinator', count: callsOf('git'), detail: 'git and PR work belongs to a subagent or the ship script' });
    }
    if (callsOf('command') > 0) {
      scopeWarnings.push({
        code: 'COORDINATOR_COMMANDS',
        run: 'coordinator',
        count: callsOf('command'),
        detail: 'commands other than zero-token scripts; one filtered aggregate check per wave is allowed'
      });
    }
    if ((coord.projectReads || 0) > 0) {
      scopeWarnings.push({
        code: 'COORDINATOR_READS',
        run: 'coordinator',
        count: coord.projectReads,
        detail: 'reads of project files; exploring belongs to explorers and verifying to the reviewer (plugin files and .bibman/ are not counted)'
      });
    }
    const blocked = Object.values(coord.blockedCalls || {}).reduce((a, b) => a + b, 0);
    if (blocked > 0) {
      const kinds = Object.entries(coord.blockedCalls || {}).map(([a, n]) => `${a} ${n}`).join(', ');
      scopeWarnings.push({
        code: 'BLOCKED_BY_HOOK',
        run: 'coordinator',
        count: blocked,
        detail: `attempts denied by a PreToolUse hook, never executed (${kinds})`
      });
    }
    /** @type {Map<string, number>} */
    const undeclared = new Map();
    for (const sub of observed.subagents) {
      if (!Object.hasOwn(declared.roles, bareName(sub.agentType))) {
        undeclared.set(sub.agentType, (undeclared.get(sub.agentType) || 0) + 1);
      }
    }
    for (const [agentType, count] of undeclared) {
      scopeWarnings.push({
        code: 'UNDECLARED_AGENT_TYPE',
        run: agentType,
        count,
        detail: 'not a declared role; it runs on whatever model it inherits'
      });
    }
  }

  /** @type {Array<{ script: string, subcommand: string | null, status: string, runner: string }>} */
  const engineCalls = [
    ...(coord.engineCalls || []).map((c) => ({ ...c, runner: 'coordinator' })),
    ...observed.subagents.flatMap((sub) =>
      (sub.engineCalls || []).map((c) => ({ ...c, runner: `${sub.agentType}${sub.roleLabel ? ` [${sub.roleLabel}]` : ''}` }))
    )
  ];
  const expected = workflowSkills.flatMap((skill) =>
    (Object.hasOwn(EXPECTED_ENGINE_CALLS, skill) ? EXPECTED_ENGINE_CALLS[skill] : []).map((e) => ({
      skill,
      script: e.script,
      subcommand: e.subcommand,
      observed: engineCalls.some((c) => c.script === e.script && (e.subcommand === null || c.subcommand === e.subcommand))
    }))
  );

  const reviews = observed.subagents
    .filter((sub) => sub.outcome)
    .map((sub) => ({ agentType: sub.agentType, roleLabel: sub.roleLabel, ...sub.outcome }));
  // Launch timeline, with each review's verdict: `fix x7 -> review CHANGES_REQUESTED -> fix x2 -> review APPROVE`.
  // A fix round is a review that asked for changes and was followed by implementation before the next review.
  const launches = (coord.launches || []).filter((l) => !l.launchError);
  /** @type {Map<string, string>} */
  const verdictByLabel = new Map();
  for (const r of reviews) if (r.roleLabel) verdictByLabel.set(r.roleLabel, r.verdict);
  /** @type {Array<{ kind: 'fix' | 'work' | 'review' | 'other', count: number, verdict?: string | null }>} */
  const timeline = [];
  for (const l of launches) {
    const kind = launchKind(l.agentType, l.roleLabel);
    const last = timeline[timeline.length - 1];
    if (kind !== 'review' && last && last.kind === kind) {
      last.count += 1;
    } else {
      timeline.push({
        kind,
        count: 1,
        ...(kind === 'review' ? { verdict: (l.roleLabel && verdictByLabel.get(l.roleLabel)) || null } : {})
      });
    }
  }
  let fixRounds = 0;
  timeline.forEach((t, i) => {
    if (t.kind !== 'review' || !['CHANGES_REQUESTED', 'FAIL', 'REJECTED'].includes(String(t.verdict))) return;
    const rest = timeline.slice(i + 1);
    const nextReview = rest.findIndex((x) => x.kind === 'review');
    if ((nextReview < 0 ? rest : rest.slice(0, nextReview)).some((x) => x.kind === 'fix')) fixRounds += 1;
  });
  // gate.mjs verify: did each worker's first attempt pass? Only workers count: a lawgiver runs verify before
  // the code exists, where failing is expected. Only meaningful when the harness reports exit status.
  /** @type {Map<string, string>} */
  const firstVerifyByRunner = new Map();
  for (const sub of observed.subagents) {
    if (!WORK_ROLES.has(bareName(sub.agentType))) continue;
    const runner = `${sub.agentType}${sub.roleLabel ? ` [${sub.roleLabel}]` : ''}`;
    const first = (sub.engineCalls || []).find((c) => c.script === 'gate.mjs' && c.subcommand === 'verify');
    if (first && !firstVerifyByRunner.has(runner)) firstVerifyByRunner.set(runner, first.status);
  }
  const firstVerify = Array.from(firstVerifyByRunner.values());

  return {
    skillsInvoked,
    workflowSkills,
    toolCalls: { coordinator: coord.toolCalls || {} },
    blockedCalls: { coordinator: coord.blockedCalls || {} },
    activities: {
      coordinator: coord.activities || {},
      subagents: observed.subagents.map((sub) => ({
        agentType: sub.agentType,
        roleLabel: sub.roleLabel,
        activities: sub.activities || {}
      }))
    },
    scopeWarnings,
    engines: { calls: engineCalls, expected },
    quality: {
      reviews,
      reviewLaunches: launches.filter((l) => launchKind(l.agentType, l.roleLabel) === 'review').length,
      timeline,
      fixRounds,
      gateVerifyFirstAttempt: {
        runners: firstVerify.length,
        passed: firstVerify.filter((s) => s === 'ok').length,
        unknown: firstVerify.filter((s) => s === 'unknown').length
      },
      acceptanceFirstPass: 'NOT_MEASURED'
    }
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
 * @param {{ budgetStatus?: string, budgetBreaches?: Array<{ metric: string, limit: number, observed: number }>, budgetWarnings?: Array<{ metric: string, limit: number, observed: number, deprecatedKey: string }>, deprecatedBudgetKeys?: string[] }} run
 */
function budgetLabel(run) {
  if (!run.budgetStatus || run.budgetStatus === 'NO_BUDGET') return '';
  const breaches = (run.budgetBreaches || []).map((b) => `${b.metric} ${b.observed} > ${b.limit}`).join(', ');
  const warnings = (run.budgetWarnings || []).map((w) => `${w.metric} ${w.observed} > ${w.limit}`).join(', ');
  const deprecated = (run.deprecatedBudgetKeys || []).length > 0
    ? ` | DEPRECATED budget keys ${(run.deprecatedBudgetKeys || []).join(', ')} (warning only${warnings ? `: ${warnings}` : ''})`
    : '';
  return ` | budget=${run.budgetStatus}${breaches ? `: ${breaches}` : ''}${deprecated}`;
}

/**
 * ` | new=… | est≈$…` suffix: new tokens and the estimated cost (or UNPRICED with the models).
 * @param {{ newTokens?: number, estimatedCostUsd?: number | null, unpricedModels?: string[] }} run
 */
function costLabel(run) {
  if (run.newTokens === undefined) return '';
  const est =
    run.estimatedCostUsd !== null && run.estimatedCostUsd !== undefined
      ? `est≈$${run.estimatedCostUsd.toFixed(4)}`
      : `est=UNPRICED${run.unpricedModels && run.unpricedModels.length > 0 ? ` (${run.unpricedModels.join(', ')})` : ''}`;
  return ` | new=${run.newTokens} | ${est}`;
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
      } | status=${rec.coordinator.status}${costLabel(rec.coordinator)}${
        rec.coordinator.baselineContextTokens !== null && rec.coordinator.baselineContextTokens !== undefined
          ? ` | baseline_context=${rec.coordinator.baselineContextTokens} overhead=${rec.coordinator.overheadAboveBaselineTokens}`
          : ''
      }${budgetLabel(rec.coordinator)}`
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
          } | observed=${obsLabel} | status=${inv.status} | tokens=${inv.totalTokens}${costLabel(inv)}${budgetLabel(inv)}`
        );
      }
    }
    lines.push('');
  }

  if (payload.workflow) lines.push(...renderWorkflow(payload.workflow), '');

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
        `- High-Tier Coordinator (${obs.coordinator.steps} steps): total=${obs.coordinator.usage.totalTokens} (input=${obs.coordinator.usage.inputTokens}, cache_read=${obs.coordinator.usage.cacheReadTokens}, cache_write=${obs.coordinator.usage.cacheWriteTokens}, output=${obs.coordinator.usage.outputTokens}, thinking=${obs.coordinator.usage.thinkingTokens})${costLabel(obs.coordinator)}`
      );
      lines.push(
        `- Subagents (${obs.subagents.length} run(s)): total=${obs.totals.subagentTokens} | delegated_share=${obs.totals.delegatedTokenSharePct}% (derived)`
      );
      for (const sub of obs.subagents) {
        lines.push(`  - ${sub.agentType}${sub.roleLabel ? ` [${sub.roleLabel}]` : ''} (${sub.steps} steps): total=${sub.usage.totalTokens}${costLabel(sub)}`);
      }
      lines.push(
        `- Grand Total: ${obs.totals.grandTotalTokens} tokens | cache_hit_rate=${obs.totals.cacheHitRatePct}% (derived)`
      );
      lines.push(
        `- New Tokens (input + cache_write + output + thinking, excludes cache re-reads): ${obs.totals.newTokens} | cache_read=${obs.totals.cacheReadTokens}`
      );
      lines.push(
        obs.totals.estimatedCostUsd !== null && obs.totals.estimatedCostUsd !== undefined
          ? `- Estimated Cost (ESTIMATE, API list prices as of ${obs.totals.pricingAsOf}): $${obs.totals.estimatedCostUsd.toFixed(4)}`
          : `- Estimated Cost: UNPRICED (no price for: ${(obs.totals.unpricedModels || []).join(', ') || 'unknown'}; models without a reliable per-token price are left out of pricing.json on purpose, see its notes; the priced runs above still show their own estimates)`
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

  // Each line is sanitized on its own, so a transcript label cannot add or erase report lines.
  return lines.map(sanitizeLabel).join('\n').trimEnd() + '\n';
}

/**
 * `delegation 27/412000 · edit 3/9000 …`: steps and new tokens per activity, non-zero only, in STEP_ACTIVITIES order.
 * @param {Record<string, { steps: number, newTokens: number }>} acts
 */
function activityLabel(acts) {
  const parts = STEP_ACTIVITIES.filter((a) => Object.hasOwn(acts, a) && acts[a].steps > 0).map(
    (a) => `${a}=${acts[a].steps} steps/${acts[a].newTokens} new`
  );
  return parts.length > 0 ? parts.join(' | ') : 'n/a (harness records no tool calls per step)';
}

/**
 * Lines of the "Workflow Signals" section (ADR 003).
 * @param {NonNullable<ReturnType<typeof analyzeWorkflow>>} wf
 * @returns {string[]}
 */
function renderWorkflow(wf) {
  const lines = ['### Workflow Signals (derived from transcripts)'];
  lines.push(`- Skills invoked: ${wf.skillsInvoked.join(', ') || 'none detected'}`);
  lines.push('- Steps and new tokens per activity:');
  lines.push(`  - coordinator: ${activityLabel(wf.activities.coordinator)}`);
  for (const sub of wf.activities.subagents) {
    lines.push(`  - ${sub.agentType}${sub.roleLabel ? ` [${sub.roleLabel}]` : ''}: ${activityLabel(sub.activities)}`);
  }
  if (wf.workflowSkills.length === 0) {
    lines.push('- Scope: not checked (no /orchestrator, /proofstack or /security-audit run detected)');
  } else if (wf.scopeWarnings.length === 0) {
    lines.push('- Scope: CLEAN');
  } else {
    lines.push(`- Scope warnings (${wf.scopeWarnings.length}):`);
    for (const w of wf.scopeWarnings) {
      const unit = w.code === 'UNDECLARED_AGENT_TYPE' ? 'run(s)' : 'call(s)';
      lines.push(`  - ${w.code} ${w.run}${w.count !== undefined ? ` x${w.count} ${unit}` : ''}: ${w.detail}`);
    }
  }
  if (wf.engines.calls.length === 0) {
    lines.push('- Zero-token engines: no calls');
  } else {
    /** @type {Map<string, { n: number, ok: number, error: number }>} */
    const grouped = new Map();
    for (const c of wf.engines.calls) {
      const key = `${c.script}${c.subcommand ? ` ${c.subcommand}` : ''} (${c.runner})`;
      const g = grouped.get(key) || { n: 0, ok: 0, error: 0 };
      g.n += 1;
      if (c.status === 'ok') g.ok += 1;
      if (c.status === 'error') g.error += 1;
      grouped.set(key, g);
    }
    lines.push(`- Zero-token engines (${wf.engines.calls.length} call(s)):`);
    for (const [key, g] of grouped) {
      lines.push(`  - ${key} x${g.n} | ok=${g.ok} error=${g.error} unknown=${g.n - g.ok - g.error}`);
    }
  }
  for (const e of wf.engines.expected.filter((x) => !x.observed)) {
    lines.push(`  - MISSING expected call for /${e.skill}: ${e.script}${e.subcommand ? ` ${e.subcommand}` : ''}`);
  }
  const q = wf.quality;
  lines.push('- Quality signals (signals, not a score):');
  if (q.reviews.length === 0) {
    lines.push('  - verdicts: none found');
  } else {
    for (const r of q.reviews) {
      lines.push(
        `  - ${r.agentType}${r.roleLabel ? ` [${r.roleLabel}]` : ''}: ${r.verdict} | findings critical=${r.findings.critical} high=${r.findings.high} medium=${r.findings.medium} low=${r.findings.low}`
      );
    }
  }
  if (q.timeline.length > 0) {
    const steps = q.timeline.map((t) =>
      t.kind === 'review' ? `review${t.verdict ? ` ${t.verdict}` : ''}` : `${t.kind}${t.count > 1 ? ` x${t.count}` : ''}`
    );
    lines.push(`  - launches: ${steps.join(' -> ')}`);
  }
  lines.push(`  - review launches=${q.reviewLaunches} | fix rounds=${q.fixRounds} (reviews that asked for changes, followed by fixes)`);
  if (q.gateVerifyFirstAttempt.runners > 0) {
    lines.push(
      `  - gate.mjs verify first attempt: passed ${q.gateVerifyFirstAttempt.passed} of ${q.gateVerifyFirstAttempt.runners}${q.gateVerifyFirstAttempt.unknown > 0 ? ` (${q.gateVerifyFirstAttempt.unknown} without exit status)` : ''}`
    );
  }
  lines.push('  - acceptance commands first pass: NOT_MEASURED (the transcript does not link a command to the plan\'s acceptance criteria)');
  return lines;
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

    const pricing = loadPricing();
    const observed =
      transcriptPaths.length > 0
        ? parseTranscriptTree(transcriptPaths, { followSubagents, redact, pricing })
        : null;

    if (subcommand === 'models') {
      const declared = resolveDeclaredModels(workspaceDir, { preset: flags.preset, redact, pluginDirs });
      const reconciliation = reconcileModels(declared, observed, { pricing });
      const workflow = analyzeWorkflow(declared, observed);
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
        reconciliation,
        workflow
      };
      if (jsonOut) {
        process.stdout.write(JSON.stringify(out, null, 2) + '\n');
      } else {
        process.stdout.write(renderHumanReport({ mode: 'models', declared, reconciliation, workflow }));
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

    const declared = resolveDeclaredModels(workspaceDir, { preset: flags.preset, redact, pluginDirs });
    const reconciliation = reconcileModels(declared, observed, { pricing });
    const workflow = analyzeWorkflow(declared, observed);
    const offlineOverhead = analyzeOfflineOverhead(workspaceDir, { contextWindow, redact, pluginDirs });
    const out = {
      schemaVersion: '1.0',
      declared,
      reconciliation,
      workflow,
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
          workflow,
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
