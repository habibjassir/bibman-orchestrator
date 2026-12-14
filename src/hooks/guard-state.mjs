// @ts-check

/**
 * Run state for the guard adapters (ADR 005, B2): the run marker, the doctor's resolved table and the frozen
 * Proofstack manifests. Every reader returns an empty value on any error: a guard must never break a session.
 */

import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {import('./guard-core.mjs').RunMarker} RunMarker
 * @typedef {import('./guard-core.mjs').TableRow} TableRow
 * @typedef {import('./guard-core.mjs').LawsManifest} LawsManifest
 */

/**
 * @param {string} dir the folder holding the per-session run files
 * @param {string} sessionId
 */
export function markerPath(dir, sessionId) {
  return path.join(dir, `${sessionId}.json`);
}

/** @param {string} file */
function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * Read a run marker, or null when there is none or it cannot be read.
 * @param {string} file
 * @returns {RunMarker | null}
 */
export function readMarker(file) {
  try {
    const raw = readJsonFile(file);
    if (raw && typeof raw.sessionId === 'string' && Array.isArray(raw.roles) && typeof raw.startedAt === 'string') return raw;
  } catch {
    // no marker
  }
  return null;
}

/**
 * @param {string} file
 * @param {RunMarker} marker
 */
export function writeMarker(file, marker) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(marker, null, 2) + '\n', 'utf8');
}

/**
 * The doctor's resolved table for this run, or null when it is missing, unreadable, for another harness, or
 * older than the run (a table left by an earlier run never applies).
 * @param {RunMarker | null} marker
 * @param {'claude' | 'antigravity'} harness
 * @returns {Record<string, TableRow> | null}
 */
export function readRunTable(marker, harness) {
  if (!marker || !marker.projectDir) return null;
  try {
    const doc = readJsonFile(path.join(marker.projectDir, '.bibman', 'models.resolved.json'));
    if (!doc || doc.schemaVersion !== '1.0' || doc.harness !== harness || !doc.roles || typeof doc.roles !== 'object') return null;
    if (!(Date.parse(doc.writtenAt) >= Date.parse(marker.startedAt))) return null;
    /** @type {Record<string, TableRow>} */
    const table = Object.create(null);
    for (const [role, row] of Object.entries(doc.roles)) {
      const r = /** @type {any} */ (row);
      if (r && typeof r.model === 'string') table[role] = { model: r.model, launchModel: typeof r.launchModel === 'string' ? r.launchModel : null };
    }
    return table;
  } catch {
    return null;
  }
}

/**
 * The frozen Proofstack manifests of this run (`.proofstack/*.laws.json` created after the run started).
 * @param {RunMarker | null} marker
 * @returns {LawsManifest[]}
 */
export function readRunManifests(marker) {
  if (!marker || !marker.projectDir) return [];
  const dir = path.join(marker.projectDir, '.proofstack');
  /** @type {LawsManifest[]} */
  const out = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.laws.json')) continue;
      try {
        const doc = readJsonFile(path.join(dir, name));
        if (!(Date.parse(doc.createdAt) >= Date.parse(marker.startedAt))) continue;
        out.push({
          ownedFiles: Array.isArray(doc.ownedFiles) ? doc.ownedFiles.filter((/** @type {unknown} */ f) => typeof f === 'string') : [],
          lawFiles: Array.isArray(doc.lawFiles) ? doc.lawFiles.map((/** @type {any} */ f) => (f && typeof f.path === 'string' ? f.path : '')).filter(Boolean) : []
        });
      } catch {
        // skip an unreadable manifest
      }
    }
  } catch {
    // no manifests
  }
  return out;
}

/**
 * Bare role names of the agents installed in the plugin (`agents/*.md`).
 * @param {string} pluginRoot
 */
export function installedRoles(pluginRoot) {
  try {
    return fs.readdirSync(path.join(pluginRoot, 'agents')).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
  } catch {
    return [];
  }
}

/**
 * The plugin's name from its manifest, or the default.
 * @param {string} pluginRoot
 * @param {string} manifestRel `.claude-plugin/plugin.json` or `plugin.json`
 */
export function pluginName(pluginRoot, manifestRel) {
  try {
    return readJsonFile(path.join(pluginRoot, manifestRel)).name || 'bibman-orchestrator';
  } catch {
    return 'bibman-orchestrator';
  }
}
