#!/usr/bin/env node
// @ts-check

/**
 * Bibman PreToolUse hook for Antigravity: the Antigravity adapter of the guard core (ADR 005, B2).
 *
 * Not shipped in the Antigravity bundle yet. It is written against Antigravity's documented hook format
 * (stdin `toolCall { id, name, args }` and `conversationId`; stdout `decision`, `reason` and `overwrite`, which is
 * shallow-merged into the tool's arguments) and goes into the bundle after the live probe H1 confirms that a
 * plugin-level `hooks.json` loads and that `overwrite` changes an `invoke_subagent` launch's `Model`.
 *
 * Antigravity documents no field that tells a subagent's call apart from the coordinator's, so this adapter
 * enforces only the launch rules: declared roles (C1) and the model per launch (C2). Coordinator-only rules
 * and owned files stay skill text plus `/telemetry` on Antigravity.
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as core from './guard-core.mjs';
import { installedRoles, markerPath, pluginName as readPluginName, readMarker, readRunTable, writeMarker } from './guard-state.mjs';

/**
 * @typedef {{ toolCall?: { id?: string, name?: string, args?: Record<string, unknown> }, conversationId?: string, cwd?: string }} AntigravityInput
 */

/**
 * Turn an Antigravity hook input into the guard's normalized call.
 * @param {AntigravityInput} input
 * @returns {import('./guard-core.mjs').GuardCall}
 */
export function normalize(input) {
  const call = input.toolCall || {};
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');
  const base = { sessionId: str(input.conversationId), cwd: str(input.cwd) || process.cwd(), caller: /** @type {const} */ ('unknown'), callerRole: null };
  const name = str(call.name);
  if (name === 'invoke_subagent') {
    return { ...base, kind: 'launch', ...(str(args.TypeName) ? { agentType: str(args.TypeName) } : {}), model: str(args.Model) || null };
  }
  if (name === 'run_command') return { ...base, kind: 'shell', command: str(args.CommandLine) };
  if (name === 'edit_file' || name === 'write_file') return { ...base, kind: 'edit', path: str(args.TargetFile) || str(args.path) };
  return { ...base, kind: 'other' };
}

/**
 * Antigravity output for a decision. A launch that must run on its agent file's model cannot be rewritten
 * (`overwrite` merges keys and cannot remove `Model`), so it is denied with the reason.
 * @param {import('./guard-core.mjs').Decision} decision
 * @returns {Record<string, unknown> | null}
 */
export function toOutput(decision) {
  if (decision.action === 'deny') return { decision: 'deny', reason: decision.reason };
  if (decision.action === 'rewrite') {
    if (!decision.model) return { decision: 'deny', reason: `${decision.reason} Launch it again without Model.` };
    return { decision: 'allow', reason: decision.reason, overwrite: { Model: decision.model } };
  }
  return null;
}

/**
 * Run the hook on one JSON input. Returns the JSON to print (or null) and never throws.
 * @param {string} stdin
 * @param {{ env?: NodeJS.ProcessEnv, now?: number, pluginRoot?: string }} [opts]
 * @returns {string | null}
 */
export function handle(stdin, opts = {}) {
  try {
    const env = opts.env || process.env;
    /** @type {AntigravityInput} */
    const input = JSON.parse(stdin);
    if (!input.toolCall) return null;
    const pluginRoot = opts.pluginRoot || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const call = normalize(input);
    const sessionId = core.safeSessionId(call.sessionId);
    const file = sessionId ? markerPath(path.join(env.BIBMAN_RUNS_DIR || os.tmpdir(), 'bibman-runs-antigravity'), sessionId) : null;
    const marker = file ? readMarker(file) : null;
    const decision = core.decide(call, {
      harness: 'antigravity',
      marker,
      installedRoles: installedRoles(pluginRoot),
      pluginName: readPluginName(pluginRoot, 'plugin.json'),
      now: opts.now ?? Date.now(),
      table: call.kind === 'launch' ? readRunTable(marker, 'antigravity') : null
    });
    if (decision.action === 'start') {
      if (file) writeMarker(file, decision.marker);
      return null;
    }
    if (decision.action === 'end') {
      if (file) fs.rmSync(file, { force: true });
      return null;
    }
    const out = toOutput(decision);
    return out ? JSON.stringify(out) : null;
  } catch {
    return null;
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
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    data += chunk;
  });
  process.stdin.on('end', () => {
    const out = handle(data);
    if (out) process.stdout.write(out + '\n');
    process.exitCode = 0;
  });
}
