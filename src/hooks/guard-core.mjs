// @ts-check

/**
 * Bibman guard core (ADR 005, B2): one pure decision function shared by every harness adapter.
 *
 * An adapter turns its harness's hook input into a normalized call, reads the run state from disk, calls
 * `decide`, and turns the decision back into its harness's output. Nothing here touches the file system,
 * so every rule is tested once, without a harness.
 *
 * While an orchestration run is active it enforces:
 *   - launches only of the roles the doctor preflight declared for this run (C1), never a built-in agent type;
 *   - each launch on the model the run's resolved table gives its role (C2), rewritten instead of denied;
 *   - implementer edits only inside the Owned Files of the run's briefs, and worker-lite edits only inside a
 *     frozen manifest's `ownedFiles` and never in its `lawFiles` (C3);
 *   - no project edits and no `git` or `gh` from the coordinator (ADR 003, decision E).
 */

export const RUN_TTL_MS = 12 * 60 * 60 * 1000;
const ENGINE_RE = /\b(?:doctor|ship|gate|audit-scan|facts|telemetry|repo-map)\.mjs\b/;

/** Per-launch model names in cost order, per harness. A launch above its table model is an escalation. */
export const MODEL_RANKS = {
  claude: ['haiku', 'sonnet', 'opus', 'fable'],
  antigravity: ['flash_lite', 'flash', 'pro']
};

/**
 * @typedef {'claude' | 'antigravity'} Harness
 * @typedef {{ sessionId: string, roles: string[], startedAt: string, projectDir?: string, ownedFiles?: string[] }} RunMarker
 * @typedef {{ model: string, launchModel: string | null }} TableRow
 * @typedef {{ ownedFiles: string[], lawFiles: string[] }} LawsManifest
 * @typedef {{
 *   kind: 'launch' | 'edit' | 'shell' | 'other',
 *   sessionId: string,
 *   cwd: string,
 *   caller: 'coordinator' | 'subagent' | 'unknown',
 *   callerRole: string | null,
 *   agentType?: string,
 *   model?: string | null,
 *   brief?: string,
 *   path?: string,
 *   command?: string
 * }} GuardCall
 * @typedef {{
 *   harness: Harness,
 *   marker: RunMarker | null,
 *   installedRoles: string[],
 *   pluginName: string,
 *   now: number,
 *   table?: Record<string, TableRow> | null,
 *   manifests?: LawsManifest[]
 * }} GuardContext
 * @typedef {{ action: 'allow', marker?: RunMarker }
 *   | { action: 'deny', reason: string }
 *   | { action: 'start', marker: RunMarker }
 *   | { action: 'end' }
 *   | { action: 'rewrite', model: string | null, reason: string, marker?: RunMarker }} Decision
 */

/** @param {string} id */
export function safeSessionId(id) {
  return /^[A-Za-z0-9._-]{1,128}$/.test(id) ? id : null;
}

/**
 * Split a shell command into the programs it runs (first word of each `&&`, `||`, `;`, `|` or newline segment).
 * @param {string} command
 */
export function segmentsOf(command) {
  return command
    .split(/&&|\|\||;|\||\n/)
    .map((s) => s.trim())
    // PowerShell: `$out = git log` runs git, and `& "git.exe" log` runs the program after the call operator.
    .map((s) => s.replace(/^\$[A-Za-z_][\w:]*\s*=\s*/, '').replace(/^&\s*/, ''))
    .filter(Boolean)
    .filter((s) => !/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)$/.test(s));
}

/**
 * True when a command runs `git` or `gh` directly (not through a zero-token script).
 * @param {string} command
 */
export function runsGit(command) {
  return segmentsOf(command).some((seg) => {
    const m = /^(?:"([^"]+)"|'([^']+)'|(\S+))/.exec(seg.replace(/^(?:env\s+|command\s+|exec\s+)/, ''));
    const program = m ? (m[1] || m[2] || m[3]).split(/[\\/]/).pop() || '' : '';
    return /^(?:git|gh)(?:\.exe)?$/i.test(program);
  });
}

/**
 * The doctor invocation in a command, if one of its segments runs `node … doctor.mjs …`. Text that only
 * mentions the doctor (a heredoc, an echo, a test regex) does not count.
 * @param {string} command
 * @returns {string | null} the segment that runs the doctor
 */
export function doctorInvocation(command) {
  // Bodies of Bash heredocs and PowerShell here-strings are data (a test file, a document), not commands.
  const code = command
    .replace(/<<-?\s*(["']?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2(?=\s|$)/g, '$3')
    .replace(/@(["'])\r?\n[\s\S]*?\n\1@/g, '""');
  return (
    segmentsOf(code).find((seg) => /^(?:node|node\.exe)\s+(?:"[^"]*doctor\.mjs"|'[^']*doctor\.mjs'|\S*doctor\.mjs)(?:\s|$)/.test(seg)) || null
  );
}

/** @param {string} value */
function unquote(value) {
  return value.replace(/^["']|["']$/g, '');
}

/** @param {string} p */
function normPath(p) {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
}

/** True when an absolute path names a drive or the root. @param {string} p */
function isAbsolute(p) {
  return /^(?:[A-Za-z]:)?\//.test(p.replace(/\\/g, '/'));
}

/**
 * The project folder the doctor reads, from the command that runs it: `--project <dir>`, else the last `cd`
 * before it, else the session's folder.
 * @param {string} command
 * @param {string} doctorSegment
 * @param {string} cwd
 */
export function doctorProjectDir(command, doctorSegment, cwd) {
  const flag = /\s--project\s+("[^"]*"|'[^']*'|\S+)/.exec(doctorSegment);
  const base = cwd.replace(/\\/g, '/');
  /** @param {string} dir */
  const resolve = (dir) => (isAbsolute(dir) ? dir.replace(/\\/g, '/') : `${base.replace(/\/$/, '')}/${dir.replace(/\\/g, '/')}`);
  if (flag) return resolve(unquote(flag[1]));
  let dir = '';
  for (const seg of segmentsOf(command)) {
    if (seg === doctorSegment) break;
    const cd = /^(?:cd|Set-Location|sl)\s+(?:-(?:Literal)?Path\s+)?("[^"]*"|'[^']*'|\S+)\s*$/i.exec(seg);
    if (cd) dir = unquote(cd[1]);
  }
  return dir ? resolve(dir) : base;
}

/**
 * The Owned Files listed in a brief: the paths in backticks on the line that says `Owned Files`, and the list
 * items right under it, indented or not (`- \`src/a.ts\``, `- src/a.ts`, `- src/a.ts — why`). Returns null when
 * the brief has no such list.
 * @param {string} brief
 * @returns {string[] | null}
 */
export function ownedFilesFromBrief(brief) {
  const lines = brief.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*(?:#+\s+)?(?:[-*]\s+)?(?:\*\*)?owned files/i.test(l));
  if (start < 0) return null;
  /** @type {string[]} */
  const files = [];
  const keep = (/** @type {string} */ file) => {
    const f = file.trim();
    if (f && !/^<.*>$/.test(f)) files.push(f);
  };
  // Paths on the header line itself, as in the plan's wave table: `Owned Files: \`a.ts\`, \`b.ts\``.
  const header = lines[start].replace(/^[^:]*owned files[^:]*:/i, '');
  for (const m of header.matchAll(/`([^`]+)`/g)) keep(m[1]);
  let seenItem = false;
  for (const line of lines.slice(start + 1)) {
    if (!seenItem && !line.trim()) continue;
    const item = /^\s*[-*]\s+`([^`]+)`|^\s*[-*]\s+([^\s`*]+)(?:\s+[—–-]\s.*)?\s*$/.exec(line);
    if (!item) break;
    seenItem = true;
    keep(item[1] || item[2]);
  }
  return files.length > 0 ? files : null;
}

/**
 * True when an edited path is one of the listed files. Listed files are relative to the project or the
 * worktree, so a match is the same path or the same path at the end of an absolute one.
 * @param {string} target
 * @param {string[]} files
 */
export function pathMatches(target, files) {
  const t = normPath(target);
  return files.some((f) => {
    const n = normPath(f);
    return t === n || t.endsWith(`/${n}`);
  });
}

/** @param {string} target */
function underBibman(target) {
  return /(?:^|\/)\.bibman\//.test(target.replace(/\\/g, '/'));
}

/**
 * The model a launch should run on, from the run's table, or undefined when the guard leaves it alone.
 * `null` means "no model on the launch": the agent file's own model.
 * @param {GuardContext} ctx
 * @param {string} role
 * @param {string | null | undefined} passed
 * @returns {{ model: string | null } | undefined}
 */
function launchTarget(ctx, role, passed) {
  const row = ctx.table && Object.hasOwn(ctx.table, role) ? ctx.table[role] : null;
  if (!row) return undefined;
  const ranks = MODEL_RANKS[ctx.harness];
  const want = row.launchModel || (ranks.includes(row.model) ? row.model : null);
  const given = typeof passed === 'string' && passed.trim() ? passed.trim() : null;
  if (!given) return row.launchModel ? { model: row.launchModel } : undefined;
  if (given === want) return undefined;
  // Escalating one launch above its table model is allowed (orchestrator Core Principle 6).
  if (want && ranks.indexOf(given) > ranks.indexOf(want) && ranks.indexOf(want) >= 0) return undefined;
  return { model: want };
}

/**
 * Decide what to do with one normalized call.
 * @param {GuardCall} call
 * @param {GuardContext} ctx
 * @returns {Decision}
 */
export function decide(call, ctx) {
  const command = call.command || '';
  const isCoordinator = call.caller === 'coordinator';

  // A harness that cannot tell callers apart (`unknown`) still starts and ends runs: subagents never run the doctor.
  const doctor = call.caller !== 'subagent' && call.kind === 'shell' ? doctorInvocation(command) : null;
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
    const sessionId = safeSessionId(call.sessionId);
    if (m && sessionId) {
      const roles = m[1].split(',').map((r) => r.trim()).filter(Boolean);
      const active = activeMarker(ctx);
      // A second preflight in the same run (a role added to the plan) adds its roles; it does not reset the run.
      const marker = active
        ? { ...active, roles: Array.from(new Set([...active.roles, ...roles])) }
        : { sessionId, roles, startedAt: new Date(ctx.now).toISOString(), projectDir: doctorProjectDir(command, doctor, call.cwd) };
      return { action: 'start', marker };
    }
    return { action: 'allow' };
  }

  const marker = activeMarker(ctx);
  if (!marker) return { action: 'allow' };
  const endHint = 'If the user asked you to work directly instead, end the orchestration first with `node <bundle root>/scripts/doctor.mjs --end-run`.';

  if (call.kind === 'launch') {
    const type = call.agentType || 'general-purpose';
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
    if (!marker.roles.includes(role)) {
      return {
        action: 'deny',
        reason:
          `Bibman orchestration: "${role}" was not declared in this run's doctor preflight (${marker.roles.join(', ')}). ` +
          'Run the doctor again with every role of the run, this one included, then launch it.'
      };
    }
    /** @type {RunMarker | undefined} */
    let updated;
    // Owned Files are recorded only where the guard can tell an implementer's edits apart (Claude Code).
    if (role === 'implementer' && ctx.harness === 'claude') {
      const owned = ownedFilesFromBrief(call.brief || '');
      if (!owned) {
        return {
          action: 'deny',
          reason:
            'Bibman orchestration: this implementer brief has no Owned Files list. Add a line that says "Owned Files" with each owned file ' +
            'as a list item under it, as the Implementer Brief template does (`references/delegation-templates.md`), then launch it again.'
        };
      }
      const known = marker.ownedFiles || [];
      if (owned.some((f) => !known.includes(f))) updated = { ...marker, ownedFiles: Array.from(new Set([...known, ...owned])) };
    }
    const target = launchTarget(ctx, role, call.model);
    if (target) {
      return {
        action: 'rewrite',
        model: target.model,
        reason: target.model
          ? `Bibman orchestration: "${role}" runs on "${target.model}" in this run (the doctor's table); the launch was set to it.`
          : `Bibman orchestration: "${role}" runs on its agent file's model in this run; the launch model was removed.`,
        ...(updated ? { marker: updated } : {})
      };
    }
    return updated ? { action: 'allow', marker: updated } : { action: 'allow' };
  }

  if (call.caller === 'subagent' && call.kind === 'edit') {
    const target = call.path || '';
    if (underBibman(target)) return { action: 'allow' };
    if (call.callerRole === 'implementer' && marker.ownedFiles && marker.ownedFiles.length > 0 && !pathMatches(target, marker.ownedFiles)) {
      return {
        action: 'deny',
        reason:
          'Bibman orchestration: this file is not in the Owned Files of this run\'s implementer briefs. ' +
          'Do not edit it: stop and report it as a BLOCKER with the file and why the unit needs it.'
      };
    }
    if (call.callerRole === 'worker-lite' && ctx.manifests && ctx.manifests.length > 0) {
      const lawFiles = ctx.manifests.flatMap((m) => m.lawFiles);
      if (pathMatches(target, lawFiles)) {
        return {
          action: 'deny',
          reason: 'Bibman orchestration: this is a frozen law file. worker-lite never edits law files: stop and escalate if the law looks wrong.'
        };
      }
      const owned = ctx.manifests.flatMap((m) => m.ownedFiles);
      if (!pathMatches(target, owned)) {
        return {
          action: 'deny',
          reason: 'Bibman orchestration: this file is not in the frozen manifest\'s ownedFiles. Edit only ownedFiles; escalate if the work needs another file.'
        };
      }
    }
    return { action: 'allow' };
  }

  if (!isCoordinator) return { action: 'allow' };

  if (call.kind === 'edit') {
    if (underBibman(call.path || '')) return { action: 'allow' };
    return {
      action: 'deny',
      reason:
        'Bibman orchestration: the coordinator does not edit project files. ' +
        'Write a brief and send the edit to an implementer (a fix brief for fixes). Only files under `.bibman/` are yours to write. ' +
        endHint
    };
  }

  if (call.kind === 'shell' && command && runsGit(command) && !segmentsOf(command).every((s) => ENGINE_RE.test(s))) {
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
 * The run marker when a run is active and not expired.
 * @param {GuardContext} ctx
 */
function activeMarker(ctx) {
  const m = ctx.marker;
  if (!m || ctx.now - Date.parse(m.startedAt) > RUN_TTL_MS) return null;
  return m;
}
