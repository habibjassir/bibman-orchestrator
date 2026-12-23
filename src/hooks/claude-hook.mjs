#!/usr/bin/env node
// @ts-check

/**
 * Bibman PreToolUse hook for the Claude Code bundle (zero dependencies, zero tokens): the Claude Code adapter
 * of the guard core (ADR 003, decision E; ADR 005, B2 and C1–C3). The rules live in `guard-core.mjs`.
 *
 * Claude Code sets `agent_id` and `agent_type` in the hook input only inside a subagent, so this adapter
 * tells the coordinator apart from its subagents.
 *
 * A run starts when the coordinator runs the doctor preflight (`doctor.mjs --roles …`) and ends with
 * `doctor.mjs --end-run`. The run is stored per session, outside the project, in `runs/<session_id>.json` under
 * the plugin's data folder (`CLAUDE_PLUGIN_DATA`), or under the system temp folder when that is not set. It
 * expires after 12 hours. During the run the adapter reads the doctor's table (`.bibman/models.resolved.json`)
 * and the frozen Proofstack manifests (`.proofstack/*.laws.json`) of the run's project, only those written
 * after the run started. Any unexpected error lets the call through: the hook must never break a session.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import * as core from './guard-core.mjs';
import { installedRoles, markerPath, pluginName as readPluginName, readMarker, readRunManifests, readRunTable, writeMarker } from './guard-state.mjs';

export const RUN_TTL_MS = core.RUN_TTL_MS;
export const runsGit = core.runsGit;
export const doctorInvocation = core.doctorInvocation;
export { installedRoles, markerPath, readRunManifests, readRunTable };

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const LAUNCH_TOOLS = new Set(['Agent', 'Task']);
/** Claude Code on Windows also runs commands with its PowerShell tool. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);

/**
 * @typedef {import('./guard-core.mjs').RunMarker} RunMarker
 * @typedef {import('./guard-core.mjs').Decision} Decision
 * @typedef {import('./guard-core.mjs').TableRow} TableRow
 * @typedef {import('./guard-core.mjs').LawsManifest} LawsManifest
 * @typedef {{
 *   session_id?: string,
 *   cwd?: string,
 *   hook_event_name?: string,
 *   tool_name?: string,
 *   tool_input?: Record<string, unknown>,
 *   agent_id?: string,
 *   agent_type?: string
 * }} HookInput
 */

/**
 * Turn a Claude Code PreToolUse input into the guard's normalized call.
 * @param {HookInput} input
 * @param {string} pluginName
 * @returns {import('./guard-core.mjs').GuardCall}
 */
export function normalize(input, pluginName) {
  const tool = String(input.tool_name || '');
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const str = (/** @type {unknown} */ v) => (typeof v === 'string' ? v : '');
  const caller = input.agent_id ? 'subagent' : 'coordinator';
  const agentType = str(input.agent_type);
  const prefix = `${pluginName}:`;
  const callerRole = caller === 'subagent' && agentType ? (agentType.startsWith(prefix) ? agentType.slice(prefix.length) : agentType) : null;
  const base = { sessionId: String(input.session_id || ''), cwd: String(input.cwd || process.cwd()), caller, callerRole };
  if (LAUNCH_TOOLS.has(tool)) {
    return {
      ...base,
      kind: 'launch',
      ...(str(toolInput.subagent_type) ? { agentType: str(toolInput.subagent_type) } : {}),
      model: str(toolInput.model) || null,
      brief: str(toolInput.prompt)
    };
  }
  if (EDIT_TOOLS.has(tool)) return { ...base, kind: 'edit', path: str(toolInput.file_path) || str(toolInput.notebook_path) };
  if (SHELL_TOOLS.has(tool)) return { ...base, kind: 'shell', command: str(toolInput.command) };
  return { ...base, kind: 'other' };
}

/**
 * Decide on one Claude Code PreToolUse input. Pure: the caller reads the marker, the table and the manifests.
 * @param {HookInput} input
 * @param {{ marker: RunMarker | null, installedRoles: string[], pluginName: string, now: number, table?: Record<string, TableRow> | null, manifests?: LawsManifest[] }} ctx
 * @returns {Decision}
 */
export function decide(input, ctx) {
  return core.decide(normalize(input, ctx.pluginName), { harness: 'claude', ...ctx });
}

/**
 * Folder holding the per-session run files. It is outside the project on purpose: in a worktree session,
 * `CLAUDE_PROJECT_DIR` can point at the main checkout, and run state never belongs in a repository.
 * @param {NodeJS.ProcessEnv} env
 */
export function runsDir(env) {
  return env.CLAUDE_PLUGIN_DATA ? path.join(env.CLAUDE_PLUGIN_DATA, 'runs') : path.join(os.tmpdir(), 'bibman-runs');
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
    /** @type {HookInput} */
    const input = JSON.parse(stdin);
    if (input.hook_event_name && input.hook_event_name !== 'PreToolUse') return null;
    const pluginRoot = opts.pluginRoot || env.CLAUDE_PLUGIN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const sessionId = core.safeSessionId(String(input.session_id || ''));
    const file = sessionId ? markerPath(runsDir(env), sessionId) : null;
    const pluginName = readPluginName(pluginRoot, path.join('.claude-plugin', 'plugin.json'));
    const marker = file ? readMarker(file) : null;
    const tool = String(input.tool_name || '');
    const decision = decide(input, {
      marker,
      installedRoles: installedRoles(pluginRoot),
      pluginName,
      now: opts.now ?? Date.now(),
      table: LAUNCH_TOOLS.has(tool) ? readRunTable(marker, 'claude') : null,
      manifests: EDIT_TOOLS.has(tool) && input.agent_id ? readRunManifests(marker) : []
    });
    const save = (/** @type {RunMarker} */ m) => {
      if (file) writeMarker(file, m);
    };
    if (decision.action === 'start') {
      save(decision.marker);
      return null;
    }
    if (decision.action === 'end' && file) {
      fs.rmSync(file, { force: true });
      return null;
    }
    if (decision.action === 'deny') {
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: decision.reason }
      });
    }
    if (decision.action === 'allow' && decision.marker) save(decision.marker);
    if (decision.action === 'rewrite') {
      if (decision.marker) save(decision.marker);
      /** @type {Record<string, unknown>} */
      const updatedInput = { ...(input.tool_input || {}) };
      if (decision.model) updatedInput.model = decision.model;
      else delete updatedInput.model;
      return JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: decision.reason, updatedInput }
      });
    }
    return null;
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
