#!/usr/bin/env node
// @ts-check

/**
 * Bibman PreToolUse hook for the Claude Code bundle (zero dependencies, zero tokens) — ADR 003, decision E.
 *
 * While an orchestration run is active in this session, it enforces at runtime what the skills ask for in text:
 *   - no launch of an agent type that is not one of the bundle's roles (no silent `general-purpose` fallback);
 *   - no file edits by the coordinator outside `.bibman/` (edits belong to subagents);
 *   - no `git` or `gh` typed by the coordinator (git and PR work goes through `ship.mjs`).
 * Subagents are never blocked here: Claude Code sets `agent_id` in the hook input only inside a subagent.
 *
 * A run starts when the coordinator runs the doctor preflight (`doctor.mjs --roles …`) and ends with
 * `doctor.mjs --end-run`. The run is stored per session, outside the project, in `runs/<session_id>.json` under
 * the plugin's data folder (`CLAUDE_PLUGIN_DATA`), or under the system temp folder when that is not set. It
 * expires after 12 hours. Any unexpected error lets the call through: the hook must never break a session.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RUN_TTL_MS = 12 * 60 * 60 * 1000;
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const LAUNCH_TOOLS = new Set(['Agent', 'Task']);
const ENGINE_RE = /\b(?:doctor|ship|gate|audit-scan|facts|telemetry)\.mjs\b/;

/**
 * @typedef {{ sessionId: string, roles: string[], startedAt: string }} RunMarker
 * @typedef {{
 *   session_id?: string,
 *   cwd?: string,
 *   hook_event_name?: string,
 *   tool_name?: string,
 *   tool_input?: Record<string, unknown>,
 *   agent_id?: string,
 *   agent_type?: string
 * }} HookInput
 * @typedef {{ action: 'allow' } | { action: 'deny', reason: string } | { action: 'start', marker: RunMarker } | { action: 'end' }} Decision
 */

/** @param {string} id */
function safeSessionId(id) {
  return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? id : null;
}

/**
 * Split a shell command into the programs it runs (first word of each `&&`, `||`, `;`, `|` or newline segment).
 * @param {string} command
 */
function segmentsOf(command) {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)$/.test(s));
}

/**
 * True when a command runs `git` or `gh` directly (not through a zero-token script).
 * @param {string} command
 */
export function runsGit(command) {
  return segmentsOf(command).some((seg) => /^(?:git|gh)(?:\.exe)?(?:\s|$)/.test(seg.replace(/^(?:env\s+|command\s+|exec\s+)/, '')));
}

/**
 * The doctor invocation in a command, if one of its segments runs `node … doctor.mjs …`. Text that only
 * mentions the doctor (a heredoc, an echo, a test regex) does not count.
 * @param {string} command
 * @returns {string | null} the segment that runs the doctor
 */
export function doctorInvocation(command) {
  return (
    segmentsOf(command).find((seg) => /^(?:node|node\.exe)\s+(?:"[^"]*doctor\.mjs"|'[^']*doctor\.mjs'|\S*doctor\.mjs)(?:\s|$)/.test(seg)) || null
  );
}

/**
 * Decide what to do with one PreToolUse call. Pure: the caller reads the marker and the installed roles.
 * @param {HookInput} input
 * @param {{ marker: RunMarker | null, installedRoles: string[], pluginName: string, now: number }} ctx
 * @returns {Decision}
 */
export function decide(input, ctx) {
  const tool = String(input.tool_name || '');
  const toolInput = input.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};
  const isCoordinator = !input.agent_id;
  const command = typeof toolInput.command === 'string' ? toolInput.command : '';

  const doctor = isCoordinator && tool === 'Bash' ? doctorInvocation(command) : null;
  if (doctor) {
    if (/\s--end-run(?:\s|$)/.test(doctor)) return { action: 'end' };
    // The command that starts a run is already inside it: git chained to the preflight is denied too.
    if (/\s--roles\s/.test(doctor) && runsGit(command)) {
      return {
        action: 'deny',
        reason:
          'Bibman orchestration: this command starts an orchestration run and also runs git or gh. ' +
          'Run the doctor preflight on its own; git and PR work during the run goes through `skills/orchestrator/scripts/ship.mjs`.'
      };
    }
    const m = /\s--roles\s+["']?([A-Za-z0-9,-]+)/.exec(doctor);
    const sessionId = safeSessionId(String(input.session_id || ''));
    if (m && sessionId) {
      const roles = m[1].split(',').map((r) => r.trim()).filter(Boolean);
      return { action: 'start', marker: { sessionId, roles, startedAt: new Date(ctx.now).toISOString() } };
    }
    return { action: 'allow' };
  }

  const marker = ctx.marker;
  if (!marker || ctx.now - Date.parse(marker.startedAt) > RUN_TTL_MS) return { action: 'allow' };
  const endHint = 'If the user asked you to work directly instead, end the orchestration first with `node <bundle root>/scripts/doctor.mjs --end-run`.';

  if (LAUNCH_TOOLS.has(tool)) {
    const type = typeof toolInput.subagent_type === 'string' ? toolInput.subagent_type : 'general-purpose';
    const prefix = `${ctx.pluginName}:`;
    const role = type.startsWith(prefix) ? type.slice(prefix.length) : type;
    if (!ctx.installedRoles.includes(role)) {
      return {
        action: 'deny',
        reason:
          `Bibman orchestration: "${type}" is not one of this plugin's roles (${ctx.installedRoles.join(', ')}). ` +
          'Launch the declared role, or stop and report why it cannot launch (role, exact error, likely cause, fix). ' +
          'Never fall back to a built-in agent type. ' + endHint
      };
    }
    return { action: 'allow' };
  }

  if (!isCoordinator) return { action: 'allow' };

  if (EDIT_TOOLS.has(tool)) {
    const target = String(toolInput.file_path || toolInput.notebook_path || '').replace(/\\/g, '/');
    if (/(?:^|\/)\.bibman\//.test(target)) return { action: 'allow' };
    return {
      action: 'deny',
      reason:
        'Bibman orchestration: the coordinator does not edit project files. ' +
        'Write a brief and send the edit to an implementer (a fix brief for fixes). Only files under `.bibman/` are yours to write. ' +
        endHint
    };
  }

  if (tool === 'Bash' && command && runsGit(command) && !segmentsOf(command).every((s) => ENGINE_RE.test(s))) {
    return {
      action: 'deny',
      reason:
        'Bibman orchestration: the coordinator does not run git or gh. ' +
        'Commits, pushes, pull requests and worktree merges go through `skills/orchestrator/scripts/ship.mjs` with a spec in `.bibman/ship.json`; ' +
        'questions about the diff go to the reviewer. ' + endHint
    };
  }
  return { action: 'allow' };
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
 * @param {string} dir the folder from `runsDir`
 * @param {string} sessionId
 */
export function markerPath(dir, sessionId) {
  return path.join(dir, `${sessionId}.json`);
}

/**
 * Read a run marker, or null when there is none or it cannot be read.
 * @param {string} file
 * @returns {RunMarker | null}
 */
function readMarker(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (raw && typeof raw.sessionId === 'string' && Array.isArray(raw.roles) && typeof raw.startedAt === 'string') return raw;
  } catch {
    // no marker
  }
  return null;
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
    const sessionId = safeSessionId(String(input.session_id || ''));
    const file = sessionId ? markerPath(runsDir(env), sessionId) : null;
    let pluginName = 'bibman-orchestrator';
    try {
      pluginName = JSON.parse(fs.readFileSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8')).name || pluginName;
    } catch {
      // default name
    }
    const decision = decide(input, {
      marker: file ? readMarker(file) : null,
      installedRoles: installedRoles(pluginRoot),
      pluginName,
      now: opts.now ?? Date.now()
    });
    if (decision.action === 'start' && file) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(decision.marker, null, 2) + '\n', 'utf8');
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
