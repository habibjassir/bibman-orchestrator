#!/usr/bin/env node
// @ts-check

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Redact OS host home paths (`C:\Users\<id>`, `/Users/<id>`, `/home/<id>`) into `<HOME>`.
 * @param {string} inputPath
 * @param {string} [homeDir]
 * @returns {string}
 */
export function redactHomePath(inputPath, homeDir = os.homedir()) {
  if (!inputPath) return inputPath;
  let norm = String(inputPath).replace(/\\/g, '/');
  const normHome = homeDir ? String(homeDir).replace(/\\/g, '/').replace(/\/+$/, '') : '';
  if (normHome.length > 1) {
    if (norm.toLowerCase() === normHome.toLowerCase()) {
      norm = '<HOME>';
    } else if (norm.toLowerCase().startsWith(normHome.toLowerCase() + '/')) {
      norm = '<HOME>' + norm.slice(normHome.length);
    }
  }
  norm = norm.replace(/^[a-zA-Z]:\/[Uu]sers\/[^/\s"']+(?=\/|$)/, '<HOME>');
  norm = norm.replace(/^\/Users\/[^/\s"']+(?=\/|$)/, '<HOME>');
  norm = norm.replace(/^\/home\/[^/\s"']+(?=\/|$)/, '<HOME>');
  return norm;
}

/**
 * Mask secret values, private key headers, and personal workstation names inside a line excerpt.
 * @param {string} line
 * @param {{ trim?: boolean, maxLength?: number }} [opts]
 * @returns {string}
 */
export function maskSensitiveExcerpt(line, opts = {}) {
  const shouldTrim = opts.trim !== false;
  const maxLength = opts.maxLength === undefined ? 160 : opts.maxLength;
  let masked = shouldTrim ? line.trim() : line;
  masked = masked.replace(/\b(gh[pousr]_)([A-Za-z0-9_]{30,})\b/g, '$1<REDACTED_SECRET>');
  masked = masked.replace(/\b((?:AKIA|ASIA)(?!IOSFODNN7EXAMPLE\b))([0-9A-Z]{16})\b/g, '$1<REDACTED_SECRET>');
  masked = masked.replace(/\b(xox[baprs]-)([0-9A-Za-z-]{20,})\b/g, '$1<REDACTED_SECRET>');
  masked = masked.replace(
    /\b(sk-(?:proj-|live-)?|(?:sk|rk)_live_)([A-Za-z0-9_-]{20,})\b/g,
    '$1<REDACTED_SECRET>'
  );
  masked = masked.replace(
    /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/g,
    '-----BEGIN <REDACTED_PRIVATE_KEY>-----'
  );
  masked = masked.replace(
    /([A-Za-z]:(?:\\{1,2}|\/)[Uu]sers(?:\\{1,2}|\/))(?!Public\b|Default\b|All Users\b|<)[A-Za-z0-9][A-Za-z0-9._-]*/g,
    '$1<REDACTED_USER>'
  );
  masked = masked.replace(
    /((?<![A-Za-z0-9_:])\/Users\/)(?!Shared\b|<)[A-Za-z0-9][A-Za-z0-9._-]*(?=\/|['"\s),]|$)/g,
    '$1<REDACTED_USER>'
  );
  masked = masked.replace(
    /((?<![A-Za-z0-9_:])\/home\/)(?!runner\b|ubuntu\b|node\b|nonroot\b|debian\b|<)[A-Za-z0-9][A-Za-z0-9._-]*(?=\/|['"\s),]|$)/g,
    '$1<REDACTED_USER>'
  );
  if (maxLength > 0 && masked.length > maxLength) {
    masked = masked.slice(0, maxLength - 3) + '...';
  }
  return masked;
}

/**
 * Normalize and validate a safe workspace-relative POSIX path without traversal.
 * @param {string} rawPath
 * @param {string} label
 * @returns {string}
 */
export function normalizeSafeRelPath(rawPath, label) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new ConfigError(`${label} cannot be empty.`);
  }
  const clean = rawPath.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) {
    throw new ConfigError(`${label} must be a relative path inside the workspace: "${rawPath}"`);
  }
  const parts = clean.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    throw new ConfigError(`${label} must not contain empty, ".", or ".." segments: "${rawPath}"`);
  }
  return clean;
}

/**
 * Whether a repository-relative path looks like test or fixture material (test dirs, `*.test.*`, `*.spec.*`).
 * @param {string} relPath
 * @returns {boolean}
 */
export function isLikelyFixturePath(relPath) {
  const p = relPath.replace(/\\/g, '/');
  return (
    /(^|\/)(tests?|__tests__|fixtures?|__fixtures__|testdata|spec)\//i.test(p) ||
    /\.(test|spec)\.[^/]+$/i.test(p)
  );
}

const JS_TS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const IGNORED_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'dist-plugin', '.proofstack']);
const IGNORED_BUILTINS = new Set([
  'length',
  'map',
  'filter',
  'forEach',
  'push',
  'pop',
  'shift',
  'unshift',
  'join',
  'slice',
  'splice',
  'includes',
  'trim',
  'split',
  'toString',
  'valueOf',
  'replace',
  'replaceAll',
  'startsWith',
  'endsWith',
  'sort',
  'keys',
  'values',
  'entries',
  'has',
  'get',
  'set',
  'size',
  'test',
  'exec',
  'match',
  'indexOf',
  'lastIndexOf',
  'toLowerCase',
  'toUpperCase',
  'toLocaleLowerCase',
  'concat',
  'flatMap',
  'every',
  'some',
  'find',
  'reduce',
  'charAt',
  'charCodeAt',
  'at',
  'hasOwnProperty',
  'isArray',
  'from'
]);

const LOOP_INDEX_KEYS = new Set([
  'i',
  'j',
  'k',
  'idx',
  'index',
  'n',
  'm',
  'pos',
  'col',
  'row',
  'lineIdx',
  'lineNum',
  'offset',
  'cursor',
  'len',
  'start',
  'end',
  'count',
  'step',
  'attempt',
  'depth',
  'level'
]);

const ARRAY_CONTAINER_TAILS = new Set([
  'lines',
  'parts',
  'args',
  'argv',
  'tokens',
  'chars',
  'bytes',
  'buf',
  'arr',
  'list',
  'items',
  'entries',
  'matches',
  'match',
  'projections',
  'rawLines',
  'results',
  'files',
  'paths',
  'segments',
  'chunks',
  'blocks',
  'stack',
  'queue',
  'rows',
  'cols',
  'slices',
  'pointers',
  'findings',
  'violations',
  'reasons',
  'errors',
  'cmds',
  'rules',
  'groups',
  'keys',
  'values',
  'candidates',
  'subagents',
  'steps',
  'breaches',
  'verdicts',
  'hypotheses',
  'ranges',
  'argvList',
  'rest',
  'env'
]);

const JS_REGULAR_FS_RE =
  /\bfs\.(existsSync|statSync|readFileSync|writeFileSync|rmSync|unlinkSync|mkdirSync|cpSync|readdirSync|copyFileSync|renameSync)\s*\(/g;
const JS_SYMLINK_FS_RE = /\bfs\.(lstatSync|readlinkSync)\s*\(/g;
const JS_CANON_FS_RE = /\bfs\.(realpathSync)\s*\(/g;

const RUST_REGULAR_FS_RE =
  /\bfs::(metadata|read_to_string|read|write|remove_file|remove_dir_all|read_dir|create_dir_all|copy|rename)\s*\(/g;
const RUST_METHOD_FS_RE = /\.(exists|is_file)\s*\(\s*\)/g;
const RUST_SYMLINK_FS_RE = /\bfs::(symlink_metadata|read_link)\s*\(/g;
const RUST_CANON_FS_RE = /\bfs::(canonicalize)\s*\(/g;

const STAT_OR_READ_OPS = new Set([
  'existsSync',
  'statSync',
  'readFileSync',
  'readdirSync',
  'metadata',
  'read_to_string',
  'read',
  'read_dir',
  'exists',
  'is_file'
]);

/**
 * @param {string} text
 * @returns {string}
 */
function sha256Text(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * @param {string} line
 * @returns {boolean}
 */
function isCommentLine(line) {
  const t = line.trim();
  return !t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
}

/**
 * Extract filesystem and symlink-awareness facts for one source file (0 LLM tokens).
 * @param {string} relPath
 * @param {string} content
 */
export function extractFsOps(relPath, content) {
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.posix.extname(norm).toLowerCase();
  const isJsTs = JS_TS_EXTS.has(ext);
  const isRust = ext === '.rs';
  if (!isJsTs && !isRust) return null;

  /** @type {Set<string>} */
  const ops = new Set();
  /** @type {Set<string>} */
  const symlinkOps = new Set();
  /** @type {Set<string>} */
  const canonicalizeOps = new Set();
  /** @type {Record<string, number[]>} */
  const linesByOp = Object.create(null);

  /**
   * @param {string} op
   * @param {number} lineNo
   */
  const recordLine = (op, lineNo) => {
    if (!linesByOp[op]) linesByOp[op] = [];
    if (linesByOp[op].length < 8 && !linesByOp[op].includes(lineNo)) {
      linesByOp[op].push(lineNo);
    }
  };

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    const lineNo = i + 1;

    if (isJsTs) {
      for (const [re, targetSet] of [
        [JS_REGULAR_FS_RE, ops],
        [JS_SYMLINK_FS_RE, symlinkOps],
        [JS_CANON_FS_RE, canonicalizeOps]
      ]) {
        const rx = /** @type {RegExp} */ (re);
        rx.lastIndex = 0;
        let m;
        while ((m = rx.exec(line)) !== null) {
          /** @type {Set<string>} */ (targetSet).add(m[1]);
          recordLine(m[1], lineNo);
        }
      }
    } else if (isRust) {
      for (const [re, targetSet] of [
        [RUST_REGULAR_FS_RE, ops],
        [RUST_METHOD_FS_RE, ops],
        [RUST_SYMLINK_FS_RE, symlinkOps],
        [RUST_CANON_FS_RE, canonicalizeOps]
      ]) {
        const rx = /** @type {RegExp} */ (re);
        rx.lastIndex = 0;
        let m;
        while ((m = rx.exec(line)) !== null) {
          /** @type {Set<string>} */ (targetSet).add(m[1]);
          recordLine(m[1], lineNo);
        }
      }
    }
  }

  if (ops.size === 0 && symlinkOps.size === 0 && canonicalizeOps.size === 0) {
    return null;
  }

  const sortedOps = Array.from(ops).sort();
  const sortedSymlinkOps = Array.from(symlinkOps).sort();
  const sortedCanonOps = Array.from(canonicalizeOps).sort();

  return {
    file: norm,
    ops: sortedOps,
    symlinkOps: sortedSymlinkOps,
    canonicalizeOps: sortedCanonOps,
    lines: linesByOp,
    hasUncheckedStatOrRead:
      sortedSymlinkOps.length === 0 && sortedOps.some((op) => STAT_OR_READ_OPS.has(op))
  };
}

/**
 * Extract manifest/config fields and CLI flags read or validated by a source file.
 * @param {string} relPath
 * @param {string} content
 */
export function extractValidatedFields(relPath, content) {
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.posix.extname(norm).toLowerCase();
  const isJsTs = JS_TS_EXTS.has(ext);
  const isRust = ext === '.rs';
  if (!isJsTs && !isRust) return null;

  /** @type {Map<string, number>} */
  const fieldLines = new Map();
  /** @param {string} name @param {number} lineNo */
  const addField = (name, lineNo) => {
    if (!name || IGNORED_BUILTINS.has(name)) return;
    if (!fieldLines.has(name)) {
      fieldLines.set(name, lineNo);
    }
  };

  const jsObjPropRe = /\b(?:manifest|raw|spec|obj)\.([a-zA-Z_][a-zA-Z0-9_]*)\b/g;
  const jsHasOwnRe =
    /(?:Object\.hasOwn|hasOwnProperty\.call)\(\s*(?:manifest|raw|spec|obj)\s*,\s*['"]([a-zA-Z0-9_-]+)['"]/g;
  const jsRulePropRe = /\b(?:extra|rule)\.(target|pattern|flags|id|description)\b/g;
  const jsFlagCallRe = /\b(?:getOne\(\s*flags\s*,|hasFlag\(\s*flags\s*,|flags\[)\s*['"]([a-zA-Z0-9_-]+)['"]/g;
  const jsFlagPropRe = /\bflags\.([a-zA-Z][a-zA-Z0-9_]*)\b/g;
  const jsBoolSetRe = /\bparseArgs\([^,]+,\s*new\s+Set\(\s*\[([^\]]+)\]/g;
  const jsStringLitRe = /['"]([a-zA-Z][a-zA-Z0-9_-]*)['"]/g;

  const rustJsonGetRe = /\b(?:raw|spec|manifest|item|proof|extra)\.get\(\s*"([a-zA-Z][a-zA-Z0-9_-]*)"\s*\)/g;
  const rustFlagRe =
    /\b(?:get_one|has_flag)\(\s*&?(?:parsed\.)?flags\s*,\s*"([a-zA-Z0-9_-]+)"\s*\)|\bparsed\.flags\.get\(\s*"([a-zA-Z0-9_-]+)"\s*\)/g;
  const rustBoolSliceRe = /\bparse_args\([^,]+,\s*&\[([^\]]+)\]/g;

  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    const lineNo = i + 1;

    if (isJsTs) {
      for (const re of [jsObjPropRe, jsHasOwnRe, jsRulePropRe, jsFlagCallRe, jsFlagPropRe]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          addField(m[1], lineNo);
        }
      }
      jsBoolSetRe.lastIndex = 0;
      let bm;
      while ((bm = jsBoolSetRe.exec(line)) !== null) {
        jsStringLitRe.lastIndex = 0;
        let sm;
        while ((sm = jsStringLitRe.exec(bm[1])) !== null) {
          addField(sm[1], lineNo);
        }
      }
    } else if (isRust) {
      for (const re of [rustJsonGetRe, rustFlagRe]) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(line)) !== null) {
          addField(m[1] || m[2], lineNo);
        }
      }
      rustBoolSliceRe.lastIndex = 0;
      let bm;
      while ((bm = rustBoolSliceRe.exec(line)) !== null) {
        jsStringLitRe.lastIndex = 0;
        let sm;
        while ((sm = jsStringLitRe.exec(bm[1])) !== null) {
          addField(sm[1], lineNo);
        }
      }
    }
  }

  if (fieldLines.size === 0) return null;
  const fields = Array.from(fieldLines.keys()).sort();
  /** @type {Record<string, number>} */
  const linesObj = Object.create(null);
  for (const f of fields) {
    linesObj[f] = /** @type {number} */ (fieldLines.get(f));
  }
  return { file: norm, fields, fieldLines: linesObj };
}

/**
 * Compare validated fields across sibling implementations (explicit `--parity-group` or auto-clustered).
 * @param {Array<{ file: string, fields: string[], fieldLines: Record<string, number> }>} fieldEntries
 * @param {string[][]} [parityGroups]
 */
export function buildParityMatrix(fieldEntries, parityGroups = []) {
  /** @type {Map<string, { file: string, fields: string[], fieldLines: Record<string, number> }>} */
  const byFile = new Map();
  for (const entry of fieldEntries) {
    byFile.set(entry.file, entry);
  }

  /** @type {string[][]} */
  let groups = [];
  if (parityGroups.length > 0) {
    for (const rawGroup of parityGroups) {
      const members = Array.from(new Set(rawGroup)).filter((f) => byFile.has(f)).sort();
      if (members.length >= 2) groups.push(members);
    }
  } else {
    const files = Array.from(byFile.keys()).sort();
    /** @type {Map<string, Set<string>>} */
    const adj = new Map(files.map((f) => [f, new Set()]));
    for (let i = 0; i < files.length; i++) {
      const a = /** @type {{ fields: string[] }} */ (byFile.get(files[i]));
      const setA = new Set(a.fields);
      for (let j = i + 1; j < files.length; j++) {
        const b = /** @type {{ fields: string[] }} */ (byFile.get(files[j]));
        let shared = 0;
        for (const f of b.fields) {
          if (setA.has(f)) shared += 1;
        }
        const union = setA.size + b.fields.length - shared;
        const jaccard = union > 0 ? shared / union : 0;
        if (shared >= 5 && jaccard >= 0.45) {
          /** @type {Set<string>} */ (adj.get(files[i])).add(files[j]);
          /** @type {Set<string>} */ (adj.get(files[j])).add(files[i]);
        }
      }
    }
    /** @type {Set<string>} */
    const visited = new Set();
    for (const f of files) {
      if (visited.has(f)) continue;
      const comp = [];
      const queue = [f];
      visited.add(f);
      while (queue.length > 0) {
        const cur = /** @type {string} */ (queue.shift());
        comp.push(cur);
        for (const nb of /** @type {Set<string>} */ (adj.get(cur))) {
          if (!visited.has(nb)) {
            visited.add(nb);
            queue.push(nb);
          }
        }
      }
      if (comp.length >= 2) {
        comp.sort();
        groups.push(comp);
      }
    }
  }

  return groups.map((members) => {
    /** @type {Map<string, string[]>} */
    const presence = new Map();
    for (const f of members) {
      const entry = /** @type {{ fields: string[] }} */ (byFile.get(f));
      for (const field of entry.fields) {
        if (!presence.has(field)) presence.set(field, []);
        /** @type {string[]} */ (presence.get(field)).push(f);
      }
    }
    /** @type {string[]} */
    const sharedFields = [];
    /** @type {Array<{ field: string, presentIn: string[], missingIn: string[] }>} */
    const divergences = [];

    for (const [field, presentIn] of presence.entries()) {
      if (presentIn.length === members.length) {
        sharedFields.push(field);
      } else {
        divergences.push({
          field,
          presentIn: [...presentIn].sort(),
          missingIn: members.filter((m) => !presentIn.includes(m))
        });
      }
    }

    sharedFields.sort();
    divergences.sort(
      (a, b) => b.presentIn.length - a.presentIn.length || a.field.localeCompare(b.field)
    );

    return {
      files: members,
      sharedFieldsCount: sharedFields.length,
      divergences
    };
  });
}

/**
 * Extract unguarded dynamic dictionary lookups (`obj[key]`) without Object.hasOwn or null-prototype safety.
 * @param {string} relPath
 * @param {string} content
 */
export function extractDictLookups(relPath, content) {
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.posix.extname(norm).toLowerCase();
  if (!JS_TS_EXTS.has(ext)) return null;

  /** @type {Set<string>} */
  const nullProtoVars = new Set();
  const nullProtoDeclRe =
    /\b(?:const|let|var)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)(?:\s*:[^=\n]+)?\s*=\s*(?:Object\.assign\(\s*)?Object\.create\(\s*null\s*\)/g;
  let nm;
  while ((nm = nullProtoDeclRe.exec(content)) !== null) {
    nullProtoVars.add(nm[1]);
  }

  const lookupRe = /\b([a-zA-Z_$][a-zA-Z0-9_$.]*)\[\s*([a-zA-Z_$][a-zA-Z0-9_$.]*)\s*\]/g;
  const lines = content.split(/\r?\n/);

  /** @type {Map<string, { expr: string, line: number, occurrences: number }>} */
  const found = new Map();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    const lineNo = i + 1;

    const windowStart = Math.max(0, i - 3);
    const guardWindow = lines.slice(windowStart, i + 1).join('\n');
    if (/\b(?:Object\.hasOwn|hasOwnProperty\.call)\s*\(/.test(guardWindow)) {
      continue;
    }

    lookupRe.lastIndex = 0;
    let m;
    while ((m = lookupRe.exec(line)) !== null) {
      if (m.index >= 1 && line[m.index - 1] === '\\') continue;
      const container = m[1];
      const key = m[2];
      if (LOOP_INDEX_KEYS.has(key)) continue;
      const tail = container.split('.').pop() || container;
      if (ARRAY_CONTAINER_TAILS.has(tail) || nullProtoVars.has(tail)) continue;
      if (container.startsWith('Object.create') || key.startsWith('Math.')) continue;

      const expr = `${container}[${key}]`;
      const existing = found.get(expr);
      if (existing) {
        existing.occurrences += 1;
      } else {
        found.set(expr, { expr, line: lineNo, occurrences: 1 });
      }
    }
  }

  if (found.size === 0) return null;
  const all = Array.from(found.values()).sort((a, b) => a.line - b.line);
  const capped = all.slice(0, 15);
  return {
    file: norm,
    unguarded: capped,
    ...(all.length > 15 ? { omittedCount: all.length - 15 } : {})
  };
}

const JS_EXEC_RE = /\b(spawnSync|spawn|execSync|exec|execFileSync|execFile)\s*\(/g;
const RUST_EXEC_RE = /\bCommand::new\s*\(/g;

/**
 * Slice a call expression from its opening `(` up to matching `)` (bounded to `maxLines`) so adjacent calls do not bleed options.
 * @param {string[]} lines
 * @param {number} startIdx
 * @param {number} openParenCol
 * @param {number} [maxLines]
 * @returns {string}
 */
function extractCallWindow(lines, startIdx, openParenCol, maxLines = 8) {
  let depth = 0;
  let started = false;
  let out = '';
  const endIdx = Math.min(lines.length, startIdx + maxLines);
  for (let r = startIdx; r < endIdx; r++) {
    const line = lines[r];
    const startCol = r === startIdx ? Math.max(0, openParenCol) : 0;
    for (let c = startCol; c < line.length; c++) {
      const ch = line[c];
      out += ch;
      if (ch === '(') {
        depth += 1;
        started = true;
      } else if (ch === ')') {
        depth -= 1;
        if (started && depth <= 0) {
          return out;
        }
      }
    }
    out += '\n';
  }
  return out;
}

/**
 * Extract external command/process execution calls and shell mode signals (`0` LLM tokens).
 * @param {string} relPath
 * @param {string} content
 */
export function extractCommandExecs(relPath, content) {
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.posix.extname(norm).toLowerCase();
  const isJsTs = JS_TS_EXTS.has(ext);
  const isRust = ext === '.rs';
  if (!isJsTs && !isRust) return null;

  /** @type {Array<{ kind: string, line: number, shellMode: string, snippet: string }>} */
  const execs = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line)) continue;
    const lineNo = i + 1;

    if (isJsTs) {
      JS_EXEC_RE.lastIndex = 0;
      let m;
      while ((m = JS_EXEC_RE.exec(line)) !== null) {
        const kind = m[1];
        const callText = extractCallWindow(lines, i, m.index + m[0].length - 1, 8);
        let shellMode = 'argv-array';
        if (/\bshell\s*:\s*true\b/.test(callText)) {
          shellMode = 'shell:true';
        } else if ((kind === 'exec' || kind === 'execSync') || /`[^`]*\$\{/.test(callText)) {
          shellMode = 'shell-string';
        }
        execs.push({
          kind,
          line: lineNo,
          shellMode,
          snippet: maskSensitiveExcerpt(line, { maxLength: 120 })
        });
      }
    } else if (isRust) {
      RUST_EXEC_RE.lastIndex = 0;
      let m;
      while ((m = RUST_EXEC_RE.exec(line)) !== null) {
        const stmtSlice = lines
          .slice(i, Math.min(lines.length, i + 6))
          .join('\n')
          .split(';')[0];
        const isShell =
          /\braw_arg\s*\(|\bCommand::new\s*\(\s*["'](?:cmd|sh|bash)["']/.test(stmtSlice) ||
          /["'](?:-c|\/C)["']/.test(stmtSlice);
        execs.push({
          kind: 'Command::new',
          line: lineNo,
          shellMode: isShell ? 'shell-subcommand' : 'argv',
          snippet: maskSensitiveExcerpt(line, { maxLength: 120 })
        });
      }
    }
  }

  if (execs.length === 0) return null;
  const capped = execs.slice(0, 12);
  return {
    file: norm,
    execs: capped,
    hasShellExec: execs.some(
      (e) => e.shellMode === 'shell:true' || e.shellMode === 'shell-string' || e.shellMode === 'shell-subcommand'
    ),
    ...(execs.length > 12 ? { omittedCount: execs.length - 12 } : {})
  };
}

/**
 * Extract compact untrusted/external input entry points per file (`0` LLM tokens).
 * @param {string} relPath
 * @param {string} content
 */
export function extractInputEntries(relPath, content) {
  const norm = relPath.replace(/\\/g, '/');
  const ext = path.posix.extname(norm).toLowerCase();
  const isJsTs = JS_TS_EXTS.has(ext);
  const isRust = ext === '.rs';
  const isWorkflowYaml = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(norm);
  if (!isJsTs && !isRust && !isWorkflowYaml) return null;

  /** @type {Array<[string, RegExp]>} */
  const detectors = isWorkflowYaml
    ? [
        ['workflow-event-expr', /\$\{\{\s*github\.event\b/],
        ['workflow-inputs', /\$\{\{\s*inputs\./],
        ['pull-request-target', /\bpull_request_target\b/]
      ]
    : isRust
      ? [
          ['cli-args', /\bparse_args\s*\(|\benv::args\b/],
          ['env-vars', /\benv::var(?:_os)?\s*\(/],
          ['json-parse', /\b(?:read_json_file|parse_json)\s*\(/],
          ['file-read', /\bfs::read_to_string\s*\(/]
        ]
      : [
          ['cli-args', /\bparseArgs\s*\(|\bprocess\.argv\b/],
          ['env-vars', /\bprocess\.env\b/],
          ['json-parse', /\b(?:readJsonFile|readJsonArgFile|JSON\.parse)\s*\(/],
          ['file-read', /\bfs\.readFileSync\s*\(/]
        ];

  /** @type {Map<string, { kind: string, firstLine: number, count: number }>} */
  const counts = new Map();
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (isWorkflowYaml ? trimmed.startsWith('#') : isCommentLine(line)) continue;
    const lineNo = i + 1;

    for (const [kind, re] of detectors) {
      if (re.test(line)) {
        const cur = counts.get(kind);
        if (cur) {
          cur.count += 1;
        } else {
          counts.set(kind, { kind, firstLine: lineNo, count: 1 });
        }
      }
    }
  }

  if (counts.size === 0) return null;
  const sources = Array.from(counts.values())
    .sort((a, b) => a.firstLine - b.firstLine || a.kind.localeCompare(b.kind))
    .slice(0, 10);
  return { file: norm, sources };
}

/**
 * @param {string} rootDir
 * @param {string} currentDir
 * @param {string[]} out
 */
function walkFiles(rootDir, currentDir, out) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkFiles(rootDir, path.join(currentDir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, path.join(currentDir, entry.name)).replace(/\\/g, '/'));
    }
  }
}

/**
 * @param {string} relFile
 * @param {string[] | undefined} prefixes
 */
function matchesPathPrefixes(relFile, prefixes) {
  if (!prefixes || prefixes.length === 0) return true;
  return prefixes.some((pre) =>
    pre === '.'
      ? !relFile.includes('/')
      : relFile === pre || relFile.startsWith(pre.endsWith('/') ? pre : `${pre}/`)
  );
}

/**
 * Extract compact structured security facts across a workspace or diff (`0` LLM tokens).
 * Writes to `<cacheDir>/facts-v1.json` ONLY when `cacheDir` is explicitly supplied.
 * @param {string} workspaceDir
 * @param {{
 *   diffRef?: string,
 *   pathPrefixes?: string[],
 *   includeFixtures?: boolean,
 *   parityGroups?: string[][],
 *   cacheDir?: string
 * }} [opts]
 */
export function extractWorkspaceFacts(workspaceDir, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${redactHomePath(absWs)}`);
  }

  /** @type {string[]} */
  let candidateFiles = [];
  if (opts.diffRef !== undefined) {
    const cleanRef = opts.diffRef.trim();
    if (!cleanRef || cleanRef.startsWith('-')) {
      throw new ConfigError(`Invalid --diff git reference "${opts.diffRef}" (must not be empty or start with "-").`);
    }
    const diffRes = spawnSync('git', ['diff', '--name-only', cleanRef], {
      cwd: absWs,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    });
    if (diffRes.status !== 0) {
      throw new ConfigError(`git diff failed for ref "${cleanRef}": ${(diffRes.stderr || '').trim()}`);
    }
    candidateFiles = (diffRes.stdout || '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .sort();
  } else {
    const lsRes = spawnSync('git', ['ls-files'], {
      cwd: absWs,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    });
    if (lsRes.status === 0 && lsRes.stdout) {
      candidateFiles = lsRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .sort();
    } else {
      walkFiles(absWs, absWs, candidateFiles);
      candidateFiles.sort();
    }
  }

  /** @type {Record<string, { sha256: string, fsOps: any, fields: any, dictLookups: any, commandExecs?: any, inputEntries?: any }>} */
  let cacheEntries = Object.create(null);
  const cacheEnabled = Boolean(opts.cacheDir);
  const cacheFile = opts.cacheDir ? path.join(path.resolve(opts.cacheDir), 'facts-v1.json') : null;
  if (cacheFile && fs.existsSync(cacheFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (parsed && parsed.version === '1.0' && parsed.entries && typeof parsed.entries === 'object') {
        cacheEntries = Object.assign(Object.create(null), parsed.entries);
      }
    } catch {
      cacheEntries = Object.create(null);
    }
  }

  let filesAnalyzed = 0;
  let fixturesSkipped = 0;
  let cacheHits = 0;
  let cacheMisses = 0;

  /** @type {any[]} */
  const fsOps = [];
  /** @type {any[]} */
  const fieldEntries = [];
  /** @type {any[]} */
  const dictLookups = [];
  /** @type {any[]} */
  const commandExecs = [];
  /** @type {any[]} */
  const inputEntries = [];
  /** @type {Record<string, { sha256: string, fsOps: any, fields: any, dictLookups: any, commandExecs: any, inputEntries: any }>} */
  const nextCacheEntries = Object.assign(Object.create(null), cacheEntries);

  for (const relFile of candidateFiles) {
    if (!matchesPathPrefixes(relFile, opts.pathPrefixes)) continue;
    if (!opts.includeFixtures && isLikelyFixturePath(relFile)) {
      fixturesSkipped += 1;
      continue;
    }

    const ext = path.posix.extname(relFile).toLowerCase();
    const isWorkflowYaml = /(^|\/)\.github\/workflows\/[^/]+\.ya?ml$/i.test(relFile);
    if (!JS_TS_EXTS.has(ext) && ext !== '.rs' && !isWorkflowYaml) continue;

    const absFile = path.join(absWs, relFile);
    if (!fs.existsSync(absFile)) continue;
    const stat = fs.statSync(absFile);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;

    const buf = fs.readFileSync(absFile);
    if (buf.includes(0)) continue;
    const text = buf.toString('utf8');
    const fileSha = sha256Text(text);

    filesAnalyzed += 1;
    let fileFacts;
    const cachedEntry = cacheEnabled && Object.hasOwn(cacheEntries, relFile) ? cacheEntries[relFile] : null;
    if (
      cachedEntry &&
      cachedEntry.sha256 === fileSha &&
      Object.hasOwn(cachedEntry, 'commandExecs') &&
      Object.hasOwn(cachedEntry, 'inputEntries')
    ) {
      cacheHits += 1;
      fileFacts = cachedEntry;
    } else {
      cacheMisses += 1;
      fileFacts = {
        sha256: fileSha,
        fsOps: extractFsOps(relFile, text),
        fields: extractValidatedFields(relFile, text),
        dictLookups: extractDictLookups(relFile, text),
        commandExecs: extractCommandExecs(relFile, text),
        inputEntries: extractInputEntries(relFile, text)
      };
      nextCacheEntries[relFile] = fileFacts;
    }

    if (fileFacts.fsOps) fsOps.push(fileFacts.fsOps);
    if (fileFacts.fields) fieldEntries.push(fileFacts.fields);
    if (fileFacts.dictLookups) dictLookups.push(fileFacts.dictLookups);
    if (fileFacts.commandExecs) commandExecs.push(fileFacts.commandExecs);
    if (fileFacts.inputEntries) inputEntries.push(fileFacts.inputEntries);
  }

  if (cacheFile) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({ version: '1.0', entries: nextCacheEntries }, null, 2) + '\n',
      'utf8'
    );
  }

  const parityMatrix = buildParityMatrix(fieldEntries, opts.parityGroups);

  const payload = {
    schemaVersion: '1.0',
    mode: opts.diffRef ? `diff:${opts.diffRef.trim()}` : 'workspace',
    workspace: redactHomePath(absWs),
    filesAnalyzed,
    fixturesSkipped,
    cache: {
      enabled: cacheEnabled,
      hits: cacheHits,
      misses: cacheMisses
    },
    estimatedTokens: 0,
    fsOps,
    parityMatrix,
    dictLookups,
    commandExecs,
    inputEntries
  };

  const jsonLen = JSON.stringify(payload).length;
  payload.estimatedTokens = Math.ceil(jsonLen / 3.5);
  return payload;
}

/**
 * Load cached verdicts keyed by `bundleSha256` from `<cacheDir>/verdicts-v1.json`.
 * @param {string | undefined} cacheDir
 * @returns {Record<string, any>}
 */
function loadVerdictCache(cacheDir) {
  /** @type {Record<string, any>} */
  const out = Object.create(null);
  if (!cacheDir) return out;
  const cacheFile = path.join(path.resolve(cacheDir), 'verdicts-v1.json');
  if (!fs.existsSync(cacheFile)) return out;
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (parsed && parsed.version === '1.0' && parsed.entries && typeof parsed.entries === 'object') {
      return Object.assign(out, parsed.entries);
    }
  } catch {
    return Object.create(null);
  }
  return out;
}

/**
 * Persist cached verdicts keyed by `bundleSha256` into `<cacheDir>/verdicts-v1.json`.
 * @param {string} cacheDir
 * @param {Record<string, any>} entries
 */
function saveVerdictCache(cacheDir, entries) {
  const cacheFile = path.join(path.resolve(cacheDir), 'verdicts-v1.json');
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(
    cacheFile,
    JSON.stringify({ version: '1.0', entries }, null, 2) + '\n',
    'utf8'
  );
}

/**
 * Package exact cited code ranges per hypothesis into sealed evidence bundles (`0` LLM tokens).
 * When `opts.cacheDir` is set, attaches previously verified verdicts matching `bundleSha256`.
 * @param {string} workspaceDir
 * @param {{ hypotheses: Array<{ id: string, claim?: string, ranges: Array<{ file: string, startLine: number, endLine: number }> }> }} request
 * @param {{ contextLines?: number, cacheDir?: string }} [opts]
 */
export function buildEvidenceBundle(workspaceDir, request, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${redactHomePath(absWs)}`);
  }
  const contextLines = opts.contextLines ?? 0;
  if (!Number.isInteger(contextLines) || contextLines < 0) {
    throw new ConfigError('--context must be a non-negative integer.');
  }
  if (!request || typeof request !== 'object' || !Array.isArray(request.hypotheses) || request.hypotheses.length === 0) {
    throw new ConfigError('Bundle request requires a non-empty "hypotheses" array.');
  }

  const verdictCacheEnabled = Boolean(opts.cacheDir);
  const verdictCache = loadVerdictCache(opts.cacheDir);
  let cacheHits = 0;
  let cacheMisses = 0;

  const hypotheses = request.hypotheses.map((hyp) => {
    if (!hyp || typeof hyp !== 'object' || typeof hyp.id !== 'string' || !hyp.id.trim()) {
      throw new ConfigError('Each hypothesis in bundle request requires a non-empty "id".');
    }
    if (!Array.isArray(hyp.ranges) || hyp.ranges.length === 0) {
      throw new ConfigError(`Hypothesis "${hyp.id}" requires at least one range { file, startLine, endLine }.`);
    }

    const snippets = hyp.ranges.map((rng) => {
      if (!rng || typeof rng !== 'object') {
        throw new ConfigError(`Invalid range entry in hypothesis "${hyp.id}".`);
      }
      const normFile = normalizeSafeRelPath(rng.file, 'range.file');
      if (!Number.isInteger(rng.startLine) || !Number.isInteger(rng.endLine) || rng.startLine < 1 || rng.endLine < rng.startLine) {
        throw new ConfigError(
          `Invalid line range ${String(rng.startLine)}..${String(rng.endLine)} for ${normFile} (must satisfy 1 <= startLine <= endLine).`
        );
      }

      const absFile = path.resolve(absWs, normFile);
      if (!absFile.startsWith(absWs + path.sep) && absFile !== absWs) {
        throw new ConfigError(`Resolved path escapes workspace: ${normFile}`);
      }
      if (!fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) {
        throw new ConfigError(`Cited file does not exist: ${normFile}`);
      }

      const fileLines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/);
      const totalFileLines = fileLines.length;
      if (rng.startLine > totalFileLines) {
        throw new ConfigError(
          `startLine ${rng.startLine} exceeds line count (${totalFileLines}) of ${normFile}.`
        );
      }

      const startLine = Math.max(1, rng.startLine - contextLines);
      const endLine = Math.min(totalFileLines, rng.endLine + contextLines);
      /** @type {Array<{ line: number, text: string }>} */
      const sliced = [];
      for (let ln = startLine; ln <= endLine; ln++) {
        sliced.push({
          line: ln,
          text: maskSensitiveExcerpt(fileLines[ln - 1], { trim: false, maxLength: 240 })
        });
      }

      return {
        file: normFile,
        startLine,
        endLine,
        totalFileLines,
        lines: sliced
      };
    });

    const bundleSha256 = sha256Text(JSON.stringify({ id: hyp.id, snippets }));
    const cachedVerdict =
      verdictCacheEnabled && Object.hasOwn(verdictCache, bundleSha256)
        ? verdictCache[bundleSha256]
        : null;
    if (verdictCacheEnabled) {
      if (cachedVerdict) cacheHits += 1;
      else cacheMisses += 1;
    }

    return {
      id: hyp.id.trim(),
      claim: typeof hyp.claim === 'string' ? hyp.claim.trim() : '',
      bundleSha256,
      cached: Boolean(cachedVerdict),
      ...(cachedVerdict ? { cachedVerdict } : {}),
      snippets
    };
  });

  return {
    schemaVersion: '1.0',
    workspace: redactHomePath(absWs),
    cache: {
      enabled: verdictCacheEnabled,
      hits: cacheHits,
      misses: cacheMisses
    },
    hypotheses
  };
}

const VALID_VERDICT_STATUSES = new Set(['CONFIRMED', 'REFUTED', 'EXTERNAL_ASSUMPTION']);

/**
 * Verify mechanically that every judge verdict cites real existing `file:line` coordinates.
 * When `opts.cacheDir` is set and all verdicts pass validation, caches entries by `bundleSha256`.
 * @param {string} workspaceDir
 * @param {{ verdicts: Array<{ id: string, status: string, severity?: string, bundleSha256?: string, citations?: Array<{ file: string, line: number }>, summary?: string }> }} payload
 * @param {{ cacheDir?: string, bundle?: { hypotheses?: Array<{ id?: string, bundleSha256?: string }> } }} [opts]
 */
export function validateVerdicts(workspaceDir, payload, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${redactHomePath(absWs)}`);
  }
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.verdicts)) {
    throw new ConfigError('Verdicts payload must contain a "verdicts" array.');
  }

  /** @type {Map<string, number>} */
  const lineCountCache = new Map();
  /** @type {string[]} */
  const errors = [];
  let confirmed = 0;
  let externalAssumptions = 0;
  let refuted = 0;

  for (const item of payload.verdicts) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim()) {
      errors.push('Every verdict entry requires a non-empty "id".');
      continue;
    }
    if (!VALID_VERDICT_STATUSES.has(item.status)) {
      errors.push(
        `Verdict "${item.id}" has invalid status "${String(item.status)}". Expected CONFIRMED, REFUTED, or EXTERNAL_ASSUMPTION.`
      );
      continue;
    }

    if (item.status === 'CONFIRMED') confirmed += 1;
    else if (item.status === 'EXTERNAL_ASSUMPTION') externalAssumptions += 1;
    else refuted += 1;

    const citations = Array.isArray(item.citations) ? item.citations : [];
    if (item.status === 'CONFIRMED' && citations.length === 0) {
      errors.push(`CONFIRMED verdict "${item.id}" requires at least one { file, line } citation.`);
      continue;
    }

    for (const cite of citations) {
      if (!cite || typeof cite !== 'object') {
        errors.push(`Verdict "${item.id}" contains a non-object citation.`);
        continue;
      }
      let normFile;
      try {
        normFile = normalizeSafeRelPath(cite.file, `verdict ${item.id} citation.file`);
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        continue;
      }
      if (!Number.isInteger(cite.line) || cite.line < 1) {
        errors.push(`Verdict "${item.id}" citation ${normFile} has invalid line number "${String(cite.line)}".`);
        continue;
      }

      let totalLines = lineCountCache.get(normFile);
      if (totalLines === undefined) {
        const absFile = path.resolve(absWs, normFile);
        if (!fs.existsSync(absFile) || !fs.statSync(absFile).isFile()) {
          errors.push(`Verdict "${item.id}" cites non-existent file "${normFile}".`);
          continue;
        }
        totalLines = fs.readFileSync(absFile, 'utf8').split(/\r?\n/).length;
        lineCountCache.set(normFile, totalLines);
      }

      if (cite.line > totalLines) {
        errors.push(
          `Verdict "${item.id}" cites ${normFile}:${cite.line}, which exceeds file length (${totalLines}).`
        );
      }
    }
  }

  let stored = 0;
  if (opts.cacheDir && errors.length === 0) {
    /** @type {Map<string, string>} */
    const shaByHypId = new Map();
    if (opts.bundle && Array.isArray(opts.bundle.hypotheses)) {
      for (const h of opts.bundle.hypotheses) {
        if (h && typeof h.id === 'string' && typeof h.bundleSha256 === 'string' && /^[a-f0-9]{64}$/.test(h.bundleSha256)) {
          shaByHypId.set(h.id.trim(), h.bundleSha256);
        }
      }
    }
    const cacheEntries = loadVerdictCache(opts.cacheDir);
    const nowIso = new Date().toISOString();
    for (const item of payload.verdicts) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
      const explicitSha =
        typeof item.bundleSha256 === 'string' && /^[a-f0-9]{64}$/.test(item.bundleSha256)
          ? item.bundleSha256
          : null;
      const resolvedSha = explicitSha || shaByHypId.get(item.id.trim()) || null;
      if (!resolvedSha) continue;
      cacheEntries[resolvedSha] = {
        id: item.id.trim(),
        status: item.status,
        ...(item.severity ? { severity: item.severity } : {}),
        ...(item.summary ? { summary: maskSensitiveExcerpt(String(item.summary), { maxLength: 240 }) } : {}),
        citations: Array.isArray(item.citations) ? item.citations : [],
        bundleSha256: resolvedSha,
        cachedAt: nowIso
      };
      stored += 1;
    }
    if (stored > 0) {
      saveVerdictCache(opts.cacheDir, cacheEntries);
    }
  }

  return {
    schemaVersion: '1.0',
    valid: errors.length === 0,
    errors,
    cache: {
      enabled: Boolean(opts.cacheDir),
      stored
    },
    summary: {
      total: payload.verdicts.length,
      confirmed,
      externalAssumptions,
      refuted
    }
  };
}
