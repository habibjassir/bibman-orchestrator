#!/usr/bin/env node
// @ts-check

/**
 * Bibman PreToolUse hook for the Antigravity bundle (zero dependencies, zero tokens): the Antigravity adapter
 * of the guard core (ADR 003, decision E; ADR 005, B2 and C1–C2). The rules live in `guard-core.mjs`.
 *
 * Antigravity passes `conversationId` and `rootConversationId` in every PreToolUse payload: they match in the
 * coordinator and differ inside a subagent (`rootConversationId` is the coordinator's conversation id). The run
 * marker is keyed by `rootConversationId || conversationId` and stored in `PLUGIN_DATA/runs` (or
 * `BIBMAN_RUNS_DIR`, or the system temp folder).
 *
 * Because Antigravity does not pass a subagent's role name, this adapter enforces launch rules (declared roles
 * and launch model via `overwrite`) and coordinator scope (no coordinator edits outside `.bibman/`, no `git` or
 * `gh` typed by the coordinator). Per-role subagent edit checks stay text + gate/telemetry on Antigravity.
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as core from './guard-core.mjs';
import { installedRoles, markerPath, pluginName as readPluginName, readMarker, readRunTable, writeMarker } from './guard-state.mjs';

/**
 * @typedef {{
 *   toolCall?: { id?: string, name?: string, args?: Record<string, unknown> },
 *   conversationId?: string,
 *   rootConversationId?: string,
 *   cwd?: string,
 *   hookEventName?: string
 * }} AntigravityInput
 */

/** @param {NodeJS.ProcessEnv} env */
export function runsDir(env) {
  if (env.BIBMAN_RUNS_DIR) return env.BIBMAN_RUNS_DIR;
  if (env.PLUGIN_DATA) return path.join(env.PLUGIN_DATA, 'runs');
  return path.join(os.tmpdir(), 'bibman-runs-antigravity');
}

/**
 * Turn an Antigravity hook input into the guard's normalized call.
 * @param {AntigravityInput} input
 * @returns {import('./guard-core.mjs').GuardCall}
 */
export function normalize(input) {
  const call = input.toolCall || {};
  const args = call.args && typeof call.args === 'object' ? call.args : {};
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');
  const convId = str(input.conversationId);
  const rootId = str(input.rootConversationId);
  /** @type {'coordinator' | 'subagent' | 'unknown'} */
  const caller = rootId && convId ? (rootId === convId ? 'coordinator' : 'subagent') : 'unknown';
  const base = { sessionId: rootId || convId, cwd: str(input.cwd) || process.cwd(), caller, callerRole: null };
  const name = str(call.name);
  if (name === 'invoke_subagent') {
    return {
      ...base,
      kind: 'launch',
      ...(str(args.TypeName) ? { agentType: str(args.TypeName) } : {}),
      model: str(args.Model) || null,
      brief: str(args.Prompt)
    };
  }
  if (name === 'run_command') return { ...base, kind: 'shell', command: str(args.CommandLine) };
  if (name === 'edit_file' || name === 'write_file') {
    return { ...base, kind: 'edit', path: str(args.Path) || str(args.TargetFile) || str(args.path) };
  }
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
    if (input.hookEventName && input.hookEventName !== 'PreToolUse') return null;
    if (!input.toolCall) return null;
    const pluginRoot = opts.pluginRoot || env.PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const call = normalize(input);
    const sessionId = core.safeSessionId(call.sessionId);
    const file = sessionId ? markerPath(runsDir(env), sessionId) : null;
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
