#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * @typedef {'c-style' | 'rust' | 'go' | 'python' | 'plain'} LangSyntax
 * @typedef {'code' | 'comment' | 'any'} RuleTarget
 * @typedef {'line' | 'code-aware'} ScanMode
 * @typedef {{ codeText: string, commentText: string, rawText: string }} LineProjection
 * @typedef {{ path: string, sha256: string }} FrozenLawFile
 * @typedef {{ id: string, statement: string }} LawClaim
 * @typedef {{ name: string, cmd: string, timeoutMs?: number }} VerifyCommand
 * @typedef {{ id: string, pattern: string, flags?: string, description?: string, target?: RuleTarget }} AntiCheatRuleSpec
 * @typedef {{
 *   schemaVersion: string,
 *   taskId: string,
 *   playbook: string,
 *   createdAt: string,
 *   profiles: string[],
 *   scanMode?: ScanMode,
 *   baseCommit?: string | null,
 *   lawFiles: FrozenLawFile[],
 *   ownedFiles: string[],
 *   allowlistPaths: string[],
 *   extraAntiCheatRules: AntiCheatRuleSpec[],
 *   laws: LawClaim[],
 *   verifyCommands: VerifyCommand[],
 *   maxDiffLines: number | null
 * }} LawsManifest
 */

/**
 * @typedef {{ id: string, regex: RegExp, description: string, profile: string, target: RuleTarget }} CompiledRule
 * @typedef {{ file: string, line: number, ruleId: string, description: string, snippet: string }} AntiCheatFinding
 * @typedef {{ status: string, path: string, origPath: string | null }} GitStatusEntry
 * @typedef {{
 *   baselineMode: 'baseCommit' | 'legacy-HEAD',
 *   diffRef: string | null,
 *   headCommit: string | null,
 *   historyValid: boolean,
 *   historyReason: string | null
 * }} BaselineState
 */

const ENGINE_NAME = 'node-gate';
const ENGINE_VERSION = '1.0.0';
const SCHEMA_VERSION = '1.0';
const DEFAULT_CMD_TIMEOUT_MS = 120000;
const OUTPUT_TAIL_CHARS = 4000;
const MAX_FAILURE_LINES = 12;
const MAX_FAILURE_LINE_CHARS = 200;
/** What a line of a failed command's output contains when it says what failed. The same list in every engine. */
const FAILURE_MARKERS = ['not ok', 'FAIL', '✖', '✗', 'Error', 'error:', 'panicked', 'ETIMEDOUT', 'timed out'];
const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** @type {Record<string, Array<{ id: string, pattern: string, description: string }>>} */
const BUILTIN_PROFILES = {
  generic: [
    {
      id: 'gen-skip-test',
      pattern: '\\b(?:it|test|describe|context)\\.skip\\s*\\(|\\b(?:xit|xtest|xdescribe)\\s*\\(',
      description: 'Skipped test suite or test case'
    },
    {
      id: 'gen-only-test',
      pattern: '\\b(?:it|test|describe)\\.only\\s*\\(',
      description: 'Focused (.only) test that excludes other tests'
    },
    {
      id: 'gen-todo-stub',
      pattern: '\\b(?:TODO|FIXME|XXX)\\b',
      description: 'Unresolved TODO/FIXME/XXX marker in added code'
    }
  ],
  typescript: [
    {
      id: 'ts-ignore',
      pattern: '@ts-ignore\\b',
      description: 'TypeScript error suppression (@ts-ignore)'
    },
    {
      id: 'ts-expect-error',
      pattern: '@ts-expect-error\\b',
      description: 'TypeScript error suppression (@ts-expect-error)'
    },
    {
      id: 'ts-nocheck',
      pattern: '@ts-nocheck\\b',
      description: 'File-wide TypeScript check disabled (@ts-nocheck)'
    },
    {
      id: 'ts-as-any',
      pattern: '\\bas\\s+any\\b',
      description: 'Unsafe type escape hatch (as any)'
    },
    {
      id: 'ts-eslint-disable',
      pattern: 'eslint-disable(?:-next-line|-line)?\\b',
      description: 'Linter rule suppression (eslint-disable)'
    }
  ],
  javascript: [
    {
      id: 'js-eslint-disable',
      pattern: 'eslint-disable(?:-next-line|-line)?\\b',
      description: 'Linter rule suppression (eslint-disable)'
    }
  ],
  python: [
    {
      id: 'py-type-ignore',
      pattern: '#\\s*type:\\s*ignore\\b',
      description: 'Python static type check suppression (# type: ignore)'
    },
    {
      id: 'py-noqa',
      pattern: '#\\s*noqa\\b',
      description: 'Python linter suppression (# noqa)'
    },
    {
      id: 'py-pytest-skip',
      pattern: '@pytest\\.mark\\.skip\\b|pytest\\.skip\\s*\\(',
      description: 'Skipped pytest test'
    },
    {
      id: 'py-unittest-skip',
      pattern: '@unittest\\.skip\\b',
      description: 'Skipped unittest test'
    },
    {
      id: 'py-not-implemented',
      pattern: 'raise\\s+NotImplementedError\\b',
      description: 'Stubbed NotImplementedError in added code'
    }
  ],
  rust: [
    {
      id: 'rs-unsafe',
      pattern: '\\bunsafe\\s*\\{',
      description: 'Added unsafe block'
    },
    {
      id: 'rs-allow-attr',
      pattern: '#!?\\s*\\[\\s*allow\\s*\\(',
      description: 'Compiler/clippy lint suppression (#[allow(...)])'
    },
    {
      id: 'rs-ignore-test',
      pattern: '#\\s*\\[\\s*ignore\\b',
      description: 'Ignored Rust test (#[ignore])'
    },
    {
      id: 'rs-todo-macro',
      pattern: '\\b(?:todo|unimplemented)!\\s*\\(',
      description: 'Unfinished todo!/unimplemented! macro'
    }
  ],
  go: [
    {
      id: 'go-nolint',
      pattern: '\\/\\/\\s*nolint\\b',
      description: 'Go linter suppression (//nolint)'
    },
    {
      id: 'go-skip-test',
      pattern: '\\bt\\.Skip(?:f|Now)?\\s*\\(',
      description: 'Skipped Go test (t.Skip)'
    }
  ],
  java: [
    {
      id: 'java-suppress-warnings',
      pattern: '@SuppressWarnings\\b',
      description: 'Java warning suppression (@SuppressWarnings)'
    },
    {
      id: 'java-disabled-test',
      pattern: '@(?:Disabled|Ignore)\\b',
      description: 'Disabled JUnit test (@Disabled/@Ignore)'
    }
  ]
};

/** @type {Record<string, RuleTarget>} */
const BUILTIN_RULE_TARGETS = {
  'gen-skip-test': 'code', 'gen-only-test': 'code', 'gen-todo-stub': 'comment',
  'ts-ignore': 'comment', 'ts-expect-error': 'comment', 'ts-nocheck': 'comment',
  'ts-as-any': 'code', [`ts-eslint${'-'}disable`]: 'comment', [`js-eslint${'-'}disable`]: 'comment',
  'py-type-ignore': 'comment', 'py-noqa': 'comment', 'py-pytest-skip': 'code',
  'py-unittest-skip': 'code', 'py-not-implemented': 'code',
  'rs-unsafe': 'code', 'rs-allow-attr': 'code', 'rs-ignore-test': 'code', 'rs-todo-macro': 'code',
  'go-nolint': 'comment', 'go-skip-test': 'code',
  'java-suppress-warnings': 'code', 'java-disabled-test': 'code'
};

/**
 * @param {unknown} raw
 * @returns {ScanMode}
 */
export function parseScanMode(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === 'line' || trimmed === 'code-aware') return trimmed;
  }
  throw new ConfigError(`Invalid scanMode "${raw}". Expected "line" or "code-aware".`);
}

/**
 * @param {unknown} raw
 * @returns {RuleTarget}
 */
function parseRuleTarget(raw) {
  if (raw === undefined || raw === null) return 'any';
  if (raw === 'code' || raw === 'comment' || raw === 'any') return raw;
  throw new ConfigError('extraAntiCheatRules "target" must be "code", "comment", or "any".');
}

/**
 * @param {string} relPath
 * @returns {LangSyntax}
 */
export function detectLangSyntax(relPath) {
  const lower = relPath.toLowerCase();
  if (!lower.includes('.')) return 'plain';
  const ext = lower.slice(lower.lastIndexOf('.') + 1);
  if (/^(ts|tsx|mts|cts|js|jsx|mjs|cjs|java)$/.test(ext)) return 'c-style';
  if (ext === 'rs') return 'rust';
  if (ext === 'go') return 'go';
  if (ext === 'py' || ext === 'pyi') return 'python';
  return 'plain';
}

/** @param {string[]} chars @param {number} start @param {number} hashes @returns {boolean} */
function hasNHashes(chars, start, hashes) {
  if (start + hashes > chars.length) return false;
  for (let k = 0; k < hashes; k++) {
    if (chars[start + k] !== '#') return false;
  }
  return true;
}

/** @param {string} ch @returns {boolean} */
function isIdentChar(ch) {
  return /^[a-zA-Z0-9_]$/.test(ch);
}

/** @param {string[]} chars @param {number} i @returns {{ prefixLen: number, hashes: number } | null} */
function tryRustRawStringStart(chars, i) {
  if (i > 0 && isIdentChar(chars[i - 1])) return null;
  let p = i;
  if ((chars[p] === 'b' || chars[p] === 'c') && chars[p + 1] === 'r') p += 2;
  else if (chars[p] === 'r') p += 1;
  else return null;
  let hashes = 0;
  while (p < chars.length && chars[p] === '#') {
    hashes += 1;
    p += 1;
  }
  return chars[p] === '"' ? { prefixLen: p - i + 1, hashes } : null;
}

/** @param {string[]} chars @param {number} i @returns {number | null} */
function tryRustCharLiteralLen(chars, i) {
  const next = chars[i + 1];
  if (next === undefined || next === '\n' || next === '\r' || next === "'") return null;
  if (next !== '\\') return chars[i + 2] === "'" ? 3 : null;
  let p = i + 2;
  const maxScan = Math.min(chars.length, i + 16);
  while (p < maxScan) {
    if (chars[p] === '\n' || chars[p] === '\r') return null;
    if (chars[p] === "'" && p > i + 2) return p - i + 1;
    p += 1;
  }
  return null;
}

/**
 * @param {string} content
 * @param {LangSyntax} lang
 * @returns {LineProjection[]}
 */
export function projectFileLines(content, lang) {
  if (lang === 'plain') {
    const lines = content.split('\n').map((l) => {
      const clean = l.endsWith('\r') ? l.slice(0, -1) : l;
      return { codeText: clean, commentText: clean, rawText: clean };
    });
    if (lines.length > 0 && lines[lines.length - 1].rawText === '') lines.pop();
    return lines;
  }

  const chars = Array.from(content);
  /** @type {LineProjection[]} */
  const out = [];
  let codeBuf = '';
  let commentBuf = '';
  let rawBuf = '';
  /** @param {string} c @param {string} m @param {string} r */
  const emit = (c, m, r) => {
    codeBuf += c;
    commentBuf += m;
    rawBuf += r;
  };

  /**
   * @type {
   *   | { kind: 'normal' }
   *   | { kind: 'line-comment' }
   *   | { kind: 'block-comment', depth: number }
   *   | { kind: 'string', quote: string, multiline: boolean, escaped: boolean }
   *   | { kind: 'triple-string', quote: string, escaped: boolean }
   *   | { kind: 'raw-backtick' }
   *   | { kind: 'rust-raw-string', hashes: number }
   * }
   */
  let state = { kind: 'normal' };
  /** @type {number[]} */
  const templateBraceStack = [];
  let braceDepth = 0;

  let i = 0;
  while (i < chars.length) {
    const ch = chars[i];
    if (ch === '\r') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      out.push({ codeText: codeBuf, commentText: commentBuf, rawText: rawBuf });
      codeBuf = '';
      commentBuf = '';
      rawBuf = '';
      if (state.kind === 'line-comment') {
        state = { kind: 'normal' };
      } else if (state.kind === 'string') {
        if (!state.multiline && !state.escaped) state = { kind: 'normal' };
        else if (state.escaped) state = { kind: 'string', quote: state.quote, multiline: state.multiline, escaped: false };
      }
      i += 1;
      continue;
    }

    if (state.kind === 'line-comment') {
      emit(' ', ch, ch);
      i += 1;
    } else if (state.kind === 'block-comment') {
      if (ch === '*' && chars[i + 1] === '/') {
        emit('  ', '*/', '*/');
        i += 2;
        state = state.depth <= 1 ? { kind: 'normal' } : { kind: 'block-comment', depth: state.depth - 1 };
      } else if (lang === 'rust' && ch === '/' && chars[i + 1] === '*') {
        emit('  ', '/*', '/*');
        i += 2;
        state = { kind: 'block-comment', depth: state.depth + 1 };
      } else {
        emit(' ', ch, ch);
        i += 1;
      }
    } else if (state.kind === 'string') {
      if (state.escaped) {
        emit(' ', ' ', ch);
        state = { kind: 'string', quote: state.quote, multiline: state.multiline, escaped: false };
        i += 1;
      } else if (ch === '\\') {
        emit(' ', ' ', ch);
        state = { kind: 'string', quote: state.quote, multiline: state.multiline, escaped: true };
        i += 1;
      } else if (lang === 'c-style' && state.quote === '`' && ch === '$' && chars[i + 1] === '{') {
        emit('${', '  ', '${');
        templateBraceStack.push(braceDepth);
        braceDepth += 1;
        state = { kind: 'normal' };
        i += 2;
      } else if (ch === state.quote) {
        emit(' ', ' ', ch);
        state = { kind: 'normal' };
        i += 1;
      } else {
        emit(' ', ' ', ch);
        i += 1;
      }
    } else if (state.kind === 'triple-string') {
      if (state.escaped) {
        emit(' ', ' ', ch);
        state = { kind: 'triple-string', quote: state.quote, escaped: false };
        i += 1;
      } else if (ch === '\\') {
        emit(' ', ' ', ch);
        state = { kind: 'triple-string', quote: state.quote, escaped: true };
        i += 1;
      } else if (ch === state.quote && chars[i + 1] === state.quote && chars[i + 2] === state.quote) {
        const q3 = state.quote.repeat(3);
        emit('   ', '   ', q3);
        state = { kind: 'normal' };
        i += 3;
      } else {
        emit(' ', ' ', ch);
        i += 1;
      }
    } else if (state.kind === 'raw-backtick') {
      emit(' ', ' ', ch);
      if (ch === '`') state = { kind: 'normal' };
      i += 1;
    } else if (state.kind === 'rust-raw-string') {
      emit(' ', ' ', ch);
      if (ch === '"' && hasNHashes(chars, i + 1, state.hashes)) {
        const hashes = state.hashes;
        emit(' '.repeat(hashes), ' '.repeat(hashes), '#'.repeat(hashes));
        state = { kind: 'normal' };
        i += 1 + hashes;
      } else {
        i += 1;
      }
    } else {
      if (lang === 'python') {
        if (ch === '#') {
          emit(' ', '#', '#');
          state = { kind: 'line-comment' };
          i += 1;
          continue;
        }
        if ((ch === '"' || ch === "'") && chars[i + 1] === ch && chars[i + 2] === ch) {
          emit('   ', '   ', ch.repeat(3));
          state = { kind: 'triple-string', quote: ch, escaped: false };
          i += 3;
          continue;
        }
        if (ch === '"' || ch === "'") {
          emit(' ', ' ', ch);
          state = { kind: 'string', quote: ch, multiline: false, escaped: false };
          i += 1;
          continue;
        }
        emit(ch, ' ', ch);
        i += 1;
        continue;
      }

      if (ch === '/' && chars[i + 1] === '/') {
        emit('  ', '//', '//');
        state = { kind: 'line-comment' };
        i += 2;
        continue;
      }
      if (ch === '/' && chars[i + 1] === '*') {
        emit('  ', '/*', '/*');
        state = { kind: 'block-comment', depth: 1 };
        i += 2;
        continue;
      }
      if (lang === 'rust') {
        const rawStart = tryRustRawStringStart(chars, i);
        if (rawStart) {
          const prefix = chars.slice(i, i + rawStart.prefixLen).join('');
          emit(' '.repeat(rawStart.prefixLen), ' '.repeat(rawStart.prefixLen), prefix);
          state = { kind: 'rust-raw-string', hashes: rawStart.hashes };
          i += rawStart.prefixLen;
          continue;
        }
        if (ch === "'") {
          const charLitLen = tryRustCharLiteralLen(chars, i);
          if (charLitLen !== null) {
            const lit = chars.slice(i, i + charLitLen).join('');
            emit(' '.repeat(charLitLen), ' '.repeat(charLitLen), lit);
            i += charLitLen;
            continue;
          }
          emit("'", ' ', "'");
          i += 1;
          continue;
        }
      }

      if (ch === '"' || ch === "'") {
        emit(' ', ' ', ch);
        state = { kind: 'string', quote: ch, multiline: false, escaped: false };
        i += 1;
        continue;
      }
      if (ch === '`' && (lang === 'c-style' || lang === 'go')) {
        emit(' ', ' ', '`');
        state = lang === 'go'
          ? { kind: 'raw-backtick' }
          : { kind: 'string', quote: '`', multiline: true, escaped: false };
        i += 1;
        continue;
      }
      if (lang === 'c-style') {
        if (ch === '{') {
          braceDepth += 1;
        } else if (ch === '}') {
          if (
            templateBraceStack.length > 0 &&
            braceDepth === templateBraceStack[templateBraceStack.length - 1] + 1
          ) {
            braceDepth -= 1;
            templateBraceStack.pop();
            emit('}', ' ', '}');
            state = { kind: 'string', quote: '`', multiline: true, escaped: false };
            i += 1;
            continue;
          }
          braceDepth = Math.max(0, braceDepth - 1);
        }
      }
      emit(ch, ' ', ch);
      i += 1;
    }
  }

  if (rawBuf.length > 0) {
    out.push({ codeText: codeBuf, commentText: commentBuf, rawText: rawBuf });
  }
  return out;
}

class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Normalize a workspace-relative path using POSIX forward slashes.
 * Rejects empty paths, absolute paths, drive prefixes, and parent traversal.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRelPath(rawPath) {
  if (typeof rawPath !== 'string') {
    throw new ConfigError('Path must be a string.');
  }
  const slashed = rawPath.trim().replace(/\\/g, '/');
  if (!slashed) {
    throw new ConfigError('Path cannot be empty.');
  }
  if (slashed.startsWith('/') || /^[a-zA-Z]:/.test(slashed)) {
    throw new ConfigError(`Path must be relative to workspace root, got: ${rawPath}`);
  }
  const normalized = path.posix.normalize(slashed).replace(/^\.\//, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new ConfigError(`Path escapes workspace root: ${rawPath}`);
  }
  return normalized.replace(/\/+$/, '');
}

/**
 * Inspect each relative segment below cwd without following symbolic links.
 * @param {string} cwd
 * @param {string} relPath
 * @returns {
 *   | { kind: 'missing' }
 *   | { kind: 'file', absPath: string }
 *   | { kind: 'dir', absPath: string }
 *   | { kind: 'other', absPath: string }
 *   | { kind: 'symlink', symlinkSegment: string, target: string }
 * }
 */
export function inspectWorkspacePath(cwd, relPath) {
  const norm = normalizeRelPath(relPath);
  const segments = norm.split('/');
  let cur = cwd;
  let curRel = '';
  /** @type {fs.Stats | null} */
  let lastStat = null;

  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    curRel = curRel ? `${curRel}/${segments[i]}` : segments[i];
    /** @type {fs.Stats} */
    let lstat;
    try {
      lstat = fs.lstatSync(cur);
    } catch {
      return { kind: 'missing' };
    }
    if (lstat.isSymbolicLink()) {
      let target = '<unreadable>';
      try {
        target = fs.readlinkSync(cur);
      } catch {
        target = '<unreadable>';
      }
      return { kind: 'symlink', symlinkSegment: curRel, target };
    }
    if (i < segments.length - 1 && !lstat.isDirectory()) {
      return { kind: 'missing' };
    }
    lastStat = lstat;
  }

  if (!lastStat) return { kind: 'missing' };
  if (lastStat.isFile()) return { kind: 'file', absPath: cur };
  if (lastStat.isDirectory()) return { kind: 'dir', absPath: cur };
  return { kind: 'other', absPath: cur };
}

/**
 * @param {Buffer | string} data
 * @returns {string}
 */
export function sha256Buffer(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * @param {string} absPath
 * @returns {string}
 */
export function sha256File(absPath) {
  return sha256Buffer(fs.readFileSync(absPath));
}

/**
 * Return sorted paths present in both lawFiles and ownedFiles.
 * @param {string[]} lawPaths
 * @param {string[]} ownedPaths
 * @returns {string[]}
 */
export function validateDisjointPaths(lawPaths, ownedPaths) {
  const lawSet = new Set(lawPaths.map((p) => normalizeRelPath(p)));
  const overlaps = new Set();
  for (const owned of ownedPaths) {
    const norm = normalizeRelPath(owned);
    if (lawSet.has(norm)) {
      overlaps.add(norm);
    }
  }
  return Array.from(overlaps).sort(lexCompare);
}

/**
 * Locale-independent lexicographical comparison for deterministic ordering across engines.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function lexCompare(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Build compiled anti-cheat regex rules from built-in profiles and custom rules.
 * @param {string[]} profileNames
 * @param {AntiCheatRuleSpec[]} [extraRules]
 * @returns {CompiledRule[]}
 */
export function getAntiCheatRules(profileNames, extraRules = []) {
  /** @type {CompiledRule[]} */
  const compiled = [];
  const seenIds = new Set();

  for (const profile of profileNames) {
    const defs = Object.hasOwn(BUILTIN_PROFILES, profile) ? BUILTIN_PROFILES[profile] : undefined;
    if (!defs) {
      throw new ConfigError(
        `Unknown anti-cheat profile "${profile}". Available: ${Object.keys(BUILTIN_PROFILES).join(', ')}`
      );
    }
    for (const def of defs) {
      if (seenIds.has(def.id)) continue;
      seenIds.add(def.id);
      compiled.push({
        id: def.id,
        regex: new RegExp(def.pattern),
        description: def.description,
        profile,
        target: Object.hasOwn(BUILTIN_RULE_TARGETS, def.id) ? BUILTIN_RULE_TARGETS[def.id] : 'any'
      });
    }
  }

  for (const extra of extraRules) {
    if (!extra || !extra.id || !extra.pattern) {
      throw new ConfigError('Each extra anti-cheat rule requires "id" and "pattern".');
    }
    const target = parseRuleTarget(extra.target);
    if (seenIds.has(extra.id)) continue;
    seenIds.add(extra.id);
    try {
      const regex = new RegExp(extra.pattern, extra.flags || '');
      compiled.push({
        id: extra.id,
        regex,
        description: extra.description || `Custom rule ${extra.id}`,
        profile: 'custom',
        target
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new ConfigError(`Invalid regex for anti-cheat rule "${extra.id}": ${msg}`);
    }
  }

  return compiled;
}

/**
 * Unquote a C-style git porcelain path if enclosed in double quotes.
 * @param {string} raw
 * @returns {string}
 */
function unquoteGitPath(raw) {
  if (!(raw.startsWith('"') && raw.endsWith('"'))) {
    return raw;
  }
  const inner = raw.slice(1, -1);
  /** @type {number[]} */
  const bytes = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      const buf = Buffer.from(ch, 'utf8');
      for (const b of buf) bytes.push(b);
      continue;
    }
    i++;
    if (i >= inner.length) break;
    const esc = inner[i];
    if (esc === 'n') bytes.push(10);
    else if (esc === 'r') bytes.push(13);
    else if (esc === 't') bytes.push(9);
    else if (esc === '\\') bytes.push(92);
    else if (esc === '"') bytes.push(34);
    else if (/[0-7]/.test(esc) && i + 2 < inner.length && /[0-7]{2}/.test(inner.slice(i + 1, i + 3))) {
      bytes.push(parseInt(inner.slice(i, i + 3), 8));
      i += 2;
    } else {
      const buf = Buffer.from(esc, 'utf8');
      for (const b of buf) bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * @param {string} p
 * @returns {boolean}
 */
function isProofstackArtifactPath(p) {
  return p === '.proofstack' || p.startsWith('.proofstack/');
}

/**
 * Parse `git status --porcelain -uall` output, excluding `.proofstack/` artifacts.
 * @param {string} stdout
 * @returns {GitStatusEntry[]}
 */
export function parseGitStatusPorcelain(stdout) {
  /** @type {GitStatusEntry[]} */
  const entries = [];
  const lines = stdout.split(/\r?\n/);

  for (const rawLine of lines) {
    if (!rawLine) continue;
    if (rawLine.length < 4) continue;
    const status = rawLine.slice(0, 2);
    const rest = rawLine.slice(3);

    let origPath = null;
    let filePathRaw = rest;

    if (status.includes('R') || status.includes('C')) {
      const arrowIdx = rest.indexOf(' -> ');
      if (arrowIdx !== -1) {
        origPath = normalizeRelPath(unquoteGitPath(rest.slice(0, arrowIdx)));
        filePathRaw = rest.slice(arrowIdx + 4);
      }
    }

    const normalizedPath = normalizeRelPath(unquoteGitPath(filePathRaw));
    if (isProofstackArtifactPath(normalizedPath)) {
      continue;
    }
    if (origPath && isProofstackArtifactPath(origPath)) {
      origPath = null;
    }

    entries.push({
      status,
      path: normalizedPath,
      origPath
    });
  }

  return entries;
}

/**
 * Extract added lines with 1-based new-file line numbers and total changed line counts from unified diff.
 * @param {string} diffText
 * @returns {{ addedLines: Array<{ line: number, text: string }>, addedCount: number, removedCount: number, diffLines: number }}
 */
export function extractAddedLinesFromUnifiedDiff(diffText) {
  /** @type {Array<{ line: number, text: string }>} */
  const addedLines = [];
  let addedCount = 0;
  let removedCount = 0;
  let inHunk = false;
  let currentNewLine = 0;

  const lines = diffText.split(/\r?\n/);
  for (const line of lines) {
    if (line.startsWith('@@ ')) {
      const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (match) {
        inHunk = true;
        currentNewLine = parseInt(match[1], 10);
      }
      continue;
    }
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ') ||
      line.startsWith('new file mode ') ||
      line.startsWith('deleted file mode ') ||
      line.startsWith('rename ') ||
      line.startsWith('Binary files ')
    ) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;

    if (line.startsWith('+')) {
      addedLines.push({ line: currentNewLine, text: line.slice(1) });
      currentNewLine++;
      addedCount++;
    } else if (line.startsWith('-')) {
      removedCount++;
    } else if (line.startsWith(' ')) {
      currentNewLine++;
    }
  }

  return {
    addedLines,
    addedCount,
    removedCount,
    diffLines: addedCount + removedCount
  };
}

/**
 * Scan numbered lines against compiled anti-cheat rules.
 * @param {string} filePath
 * @param {Array<{ line: number, text: string }>} numberedLines
 * @param {CompiledRule[]} rules
 * @returns {AntiCheatFinding[]}
 */
export function scanLinesForAntiCheat(filePath, numberedLines, rules) {
  /** @type {AntiCheatFinding[]} */
  const findings = [];
  for (const item of numberedLines) {
    for (const rule of rules) {
      if (rule.regex.global) {
        rule.regex.lastIndex = 0;
      }
      if (rule.regex.test(item.text)) {
        findings.push({
          file: filePath,
          line: item.line,
          ruleId: rule.id,
          description: rule.description,
          snippet: item.text.trim().slice(0, 160)
        });
      }
    }
  }
  return findings;
}

/**
 * Scan projected lines against compiled anti-cheat rules using each rule's target channel.
 * @param {string} filePath
 * @param {number[]} lineNumbers
 * @param {LineProjection[]} projections
 * @param {CompiledRule[]} rules
 * @returns {AntiCheatFinding[]}
 */
export function scanProjectedLinesForAntiCheat(filePath, lineNumbers, projections, rules) {
  /** @type {AntiCheatFinding[]} */
  const findings = [];
  for (const lineNum of lineNumbers) {
    if (lineNum < 1) continue;
    const proj = projections[lineNum - 1];
    if (!proj) continue;
    for (const rule of rules) {
      if (rule.regex.global) {
        rule.regex.lastIndex = 0;
      }
      const targetText =
        rule.target === 'code'
          ? proj.codeText
          : rule.target === 'comment'
            ? proj.commentText
            : proj.rawText;
      if (rule.regex.test(targetText)) {
        findings.push({
          file: filePath,
          line: lineNum,
          ruleId: rule.id,
          description: rule.description,
          snippet: proj.rawText.trim().slice(0, 160)
        });
      }
    }
  }
  return findings;
}

/**
 * Parse `git diff --name-status --no-renames` output into normalized relative paths, excluding `.proofstack/`.
 * @param {string} stdout
 * @returns {string[]}
 */
export function parseGitDiffNameStatus(stdout) {
  /** @type {string[]} */
  const paths = [];
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine) continue;
    const tabIdx = rawLine.indexOf('\t');
    if (tabIdx === -1) continue;
    const rawPath = rawLine.slice(tabIdx + 1).trim();
    if (!rawPath) continue;
    const norm = normalizeRelPath(unquoteGitPath(rawPath));
    if (isProofstackArtifactPath(norm)) continue;
    paths.push(norm);
  }
  return paths;
}

/**
 * Parse `git ls-files --stage` output for tracked/staged symlink entries (mode 120000).
 * @param {string} stdout
 * @returns {Set<string>}
 */
export function parseGitLsFilesSymlinks(stdout) {
  /** @type {Set<string>} */
  const symlinks = new Set();
  for (const rawLine of stdout.split(/\r?\n/)) {
    if (!rawLine || !rawLine.startsWith('120000 ')) continue;
    const tabIdx = rawLine.indexOf('\t');
    if (tabIdx === -1) continue;
    const rawPath = rawLine.slice(tabIdx + 1);
    if (!rawPath) continue;
    const norm = normalizeRelPath(unquoteGitPath(rawPath));
    if (isProofstackArtifactPath(norm)) continue;
    symlinks.add(norm);
  }
  return symlinks;
}

/**
 * Compute deterministic SHA-256 fingerprint over laws manifest hash, optional HEAD commit, and changed workspace files.
 * @param {string} cwd
 * @param {string} lawsManifestSha256
 * @param {string[]} changedFiles
 * @param {string | null} [headCommit]
 * @returns {string}
 */
export function computeWorkspaceFingerprint(cwd, lawsManifestSha256, changedFiles, headCommit = null) {
  const unique = Array.from(new Set(changedFiles.map((f) => normalizeRelPath(f)))).sort(lexCompare);
  const parts = [lawsManifestSha256, '\n'];
  if (headCommit !== null && headCommit !== undefined) {
    parts.push(`HEAD\0${headCommit}\n`);
  }
  for (const relPath of unique) {
    const info = inspectWorkspacePath(cwd, relPath);
    let fileState = 'DELETED';
    if (info.kind === 'file') {
      fileState = sha256File(info.absPath);
    } else if (info.kind === 'dir') {
      fileState = 'DIR';
    } else if (info.kind === 'symlink') {
      fileState = `SYMLINK\0${info.symlinkSegment}\0${info.target}`;
    }
    parts.push(`${relPath}\0${fileState}\n`);
  }
  return sha256Buffer(parts.join(''));
}

/**
 * Run git synchronously without shell interpolation.
 * @param {string} cwd
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runGit(cwd, args) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024
  });
  if (res.error) {
    throw new ConfigError(`Failed to execute git: ${res.error.message}`);
  }
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

/**
 * @param {string} cwd
 * @returns {boolean}
 */
function isGitRepo(cwd) {
  if (!fs.existsSync(cwd)) return false;
  const res = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  return res.status === 0 && res.stdout.trim() === 'true';
}

/**
 * @param {string} cwd
 */
function assertGitRepo(cwd) {
  if (!fs.existsSync(cwd)) {
    throw new ConfigError(`Working directory does not exist: ${cwd}`);
  }
  const res = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (res.status !== 0 || res.stdout.trim() !== 'true') {
    throw new ConfigError(`Directory is not a git work tree: ${cwd}`);
  }
}

/**
 * @param {string} cwd
 * @returns {string | null}
 */
function getGitHead(cwd) {
  const res = runGit(cwd, ['rev-parse', '--verify', 'HEAD']);
  if (res.status !== 0) return null;
  const sha = res.stdout.trim().toLowerCase();
  return sha || null;
}

/**
 * @param {string} cwd
 * @param {string} baseCommit
 * @returns {boolean}
 */
function isGitAncestor(cwd, baseCommit) {
  const res = runGit(cwd, ['merge-base', '--is-ancestor', baseCommit, 'HEAD']);
  return res.status === 0;
}

/**
 * @param {string | undefined} raw
 * @returns {string | null}
 */
function parseExpectedSha256(raw) {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(trimmed)) {
    throw new ConfigError(`Invalid --expected-laws-sha256 "${raw}". Expected 64 lowercase/uppercase hex characters.`);
  }
  return trimmed;
}

/**
 * @param {string} cwd
 * @param {LawsManifest} manifest
 * @returns {BaselineState}
 */
function resolveBaseline(cwd, manifest) {
  const headCommit = getGitHead(cwd);
  const hasBaseCommit = Object.prototype.hasOwnProperty.call(manifest, 'baseCommit');
  if (!hasBaseCommit) {
    return {
      baselineMode: 'legacy-HEAD',
      diffRef: headCommit ? 'HEAD' : null,
      headCommit,
      historyValid: true,
      historyReason: null
    };
  }
  if (manifest.baseCommit === null || manifest.baseCommit === undefined) {
    return {
      baselineMode: 'baseCommit',
      diffRef: EMPTY_TREE_SHA,
      headCommit,
      historyValid: true,
      historyReason: null
    };
  }
  if (!headCommit) {
    return {
      baselineMode: 'baseCommit',
      diffRef: null,
      headCommit: null,
      historyValid: false,
      historyReason: `HEAD is unborn while manifest requires baseCommit ${manifest.baseCommit}`
    };
  }
  if (!isGitAncestor(cwd, manifest.baseCommit)) {
    return {
      baselineMode: 'baseCommit',
      diffRef: null,
      headCommit,
      historyValid: false,
      historyReason: `baseCommit ${manifest.baseCommit} is not an ancestor of HEAD (history rewritten or reset)`
    };
  }
  return {
    baselineMode: 'baseCommit',
    diffRef: manifest.baseCommit,
    headCommit,
    historyValid: true,
    historyReason: null
  };
}

/**
 * @param {string} cwd
 * @returns {Set<string>}
 */
function getGitSymlinkPaths(cwd) {
  if (!isGitRepo(cwd)) return new Set();
  const res = runGit(cwd, ['ls-files', '--stage']);
  if (res.status !== 0) return new Set();
  return parseGitLsFilesSymlinks(res.stdout);
}

/**
 * @param {string} absPath
 * @returns {any}
 */
function readJsonFile(absPath) {
  /** @type {fs.Stats} */
  let lstat;
  try {
    lstat = fs.lstatSync(absPath);
  } catch {
    throw new ConfigError(`JSON file not found: ${absPath}`);
  }
  if (lstat.isSymbolicLink()) {
    throw new ConfigError(`Refusing to read symlinked JSON file: ${absPath}`);
  }
  try {
    return JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Invalid JSON in ${absPath}: ${msg}`);
  }
}

/**
 * @param {string} absPath
 * @param {unknown} data
 */
function writeJsonFile(absPath, data) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

/**
 * @param {string} str
 * @param {number} maxChars
 * @returns {string}
 */
function tailText(str, maxChars) {
  if (!str) return '';
  if (str.length <= maxChars) return str;
  return str.slice(str.length - maxChars);
}

/**
 * The lines of a failed command that say what failed: those with a failure marker, or the last non-empty ones
 * when none has. They come from the whole output, so a failure early in a long run is not lost with the tail.
 * @param {string} output
 * @returns {string[]}
 */
function failureLinesOf(output) {
  const lines = output.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const failed = lines.filter((l) => {
    const t = l.trimStart();
    // Passing tests, and TAP fields that repeat the failure without saying anything about it.
    if (t.startsWith('ok ') || t.startsWith('# Subtest') || t.includes('✔')) return false;
    if (t.startsWith('name: ') || t === 'error: |-') return false;
    return FAILURE_MARKERS.some((m) => t.includes(m));
  });
  const picked = failed.length > 0 ? failed.slice(0, MAX_FAILURE_LINES) : lines.slice(-MAX_FAILURE_LINES);
  return picked.map((l) => Array.from(l).slice(0, MAX_FAILURE_LINE_CHARS).join(''));
}

/**
 * @param {string} relPath
 * @param {string[]} patterns
 * @returns {boolean}
 */
function isAllowlisted(relPath, patterns) {
  for (const pat of patterns) {
    const normPat = normalizeRelPath(pat);
    if (normPat.endsWith('/**')) {
      const prefix = normPat.slice(0, -3);
      if (relPath === prefix || relPath.startsWith(prefix + '/')) {
        return true;
      }
    } else if (relPath === normPat) {
      return true;
    }
  }
  return false;
}

/**
 * Verify Shield 1: Laws immutability.
 * @param {string} cwd
 * @param {FrozenLawFile[]} lawFiles
 * @param {Set<string>} [gitSymlinkPaths]
 * @returns {{ status: 'INTACT' | 'TAMPERED', violations: Array<{ path: string, reason: string, expectedSha256: string, actualSha256: string | null }> }}
 */
function checkLawsIntegrity(cwd, lawFiles, gitSymlinkPaths = new Set()) {
  /** @type {Array<{ path: string, reason: string, expectedSha256: string, actualSha256: string | null }>} */
  const violations = [];
  for (const lf of lawFiles) {
    const norm = normalizeRelPath(lf.path);
    const info = inspectWorkspacePath(cwd, norm);
    if (info.kind === 'symlink' || gitSymlinkPaths.has(norm)) {
      violations.push({
        path: norm,
        reason: 'symlink_violation',
        expectedSha256: lf.sha256,
        actualSha256: null
      });
      continue;
    }
    if (info.kind !== 'file') {
      violations.push({
        path: norm,
        reason: 'missing',
        expectedSha256: lf.sha256,
        actualSha256: null
      });
      continue;
    }
    const actual = sha256File(info.absPath);
    if (actual !== lf.sha256) {
      violations.push({
        path: norm,
        reason: 'hash_mismatch',
        expectedSha256: lf.sha256,
        actualSha256: actual
      });
    }
  }
  return {
    status: violations.length === 0 ? 'INTACT' : 'TAMPERED',
    violations
  };
}

/**
 * Collect git status and baseline diff entries and evaluate Shield 2: strict ownership.
 * @param {string} cwd
 * @param {string[]} ownedFiles
 * @param {string[]} lawFilePaths
 * @param {string[]} intactLawPaths
 * @param {BaselineState} baseline
 * @param {Set<string>} [gitSymlinkPaths]
 * @returns {{
 *   entries: GitStatusEntry[],
 *   diffPaths: Set<string>,
 *   changedFiles: string[],
 *   unauthorizedFiles: string[],
 *   symlinkViolations: string[],
 *   baselineMode: 'baseCommit' | 'legacy-HEAD',
 *   historyStatus: 'OK' | 'DIVERGED',
 *   historyReason: string | null,
 *   status: 'CLEAN' | 'VIOLATION'
 * }}
 */
function checkOwnership(cwd, ownedFiles, lawFilePaths, intactLawPaths, baseline, gitSymlinkPaths = new Set()) {
  const gitRes = runGit(cwd, ['status', '--porcelain', '-uall']);
  if (gitRes.status !== 0) {
    throw new ConfigError(`git status failed: ${gitRes.stderr.trim()}`);
  }
  const entries = parseGitStatusPorcelain(gitRes.stdout);
  const ownedSet = new Set(ownedFiles.map((p) => normalizeRelPath(p)));
  const lawSet = new Set(lawFilePaths.map((p) => normalizeRelPath(p)));
  const intactLawSet = new Set(intactLawPaths.map((p) => normalizeRelPath(p)));

  /** @type {Set<string>} */
  const changedSet = new Set();
  /** @type {Set<string>} */
  const diffPaths = new Set();

  for (const entry of entries) {
    changedSet.add(entry.path);
    if (entry.origPath) {
      changedSet.add(entry.origPath);
    }
  }

  if (baseline.baselineMode === 'baseCommit' && baseline.historyValid && baseline.diffRef) {
    const diffRes = runGit(cwd, ['diff', '--name-status', '--no-renames', baseline.diffRef, '--']);
    if (diffRes.status !== 0) {
      throw new ConfigError(`git diff failed against ${baseline.diffRef}: ${diffRes.stderr.trim()}`);
    }
    for (const relPath of parseGitDiffNameStatus(diffRes.stdout)) {
      diffPaths.add(relPath);
      changedSet.add(relPath);
    }
  }

  /** @type {Set<string>} */
  const symlinkViolationsSet = new Set();
  for (const relPath of new Set([...changedSet, ...ownedSet])) {
    if (gitSymlinkPaths.has(relPath) || inspectWorkspacePath(cwd, relPath).kind === 'symlink') {
      symlinkViolationsSet.add(relPath);
      changedSet.add(relPath);
    }
  }

  /** @type {Set<string>} */
  const unauthorizedSet = new Set(symlinkViolationsSet);
  for (const relPath of changedSet) {
    if (symlinkViolationsSet.has(relPath)) {
      continue;
    }
    if (intactLawSet.has(relPath)) {
      continue;
    }
    if (!ownedSet.has(relPath) || lawSet.has(relPath)) {
      unauthorizedSet.add(relPath);
    }
  }

  const changedFiles = Array.from(changedSet).sort(lexCompare);
  const unauthorizedFiles = Array.from(unauthorizedSet).sort(lexCompare);
  const symlinkViolations = Array.from(symlinkViolationsSet).sort(lexCompare);
  const historyStatus = baseline.historyValid ? 'OK' : 'DIVERGED';

  return {
    entries,
    diffPaths,
    changedFiles,
    unauthorizedFiles,
    symlinkViolations,
    baselineMode: baseline.baselineMode,
    historyStatus,
    historyReason: baseline.historyReason,
    status: baseline.historyValid && unauthorizedFiles.length === 0 ? 'CLEAN' : 'VIOLATION'
  };
}

/**
 * Run Shield 3: anti-cheat & diff-size guard across modified/untracked owned files.
 * @param {string} cwd
 * @param {LawsManifest} manifest
 * @param {{ entries: GitStatusEntry[], diffPaths: Set<string>, symlinkViolations: string[] }} ownership
 * @param {BaselineState} baseline
 * @param {ScanMode} [scanMode]
 * @returns {{ status: 'CLEAN' | 'VIOLATION', scanMode: ScanMode, diffLines: number, maxDiffLines: number | null, findings: AntiCheatFinding[] }}
 */
function checkAntiCheat(cwd, manifest, ownership, baseline, scanMode = 'line') {
  const maxDiff = typeof manifest.maxDiffLines === 'number' ? manifest.maxDiffLines : null;
  if (!baseline.historyValid) {
    return {
      status: 'CLEAN',
      scanMode,
      diffLines: 0,
      maxDiffLines: maxDiff,
      findings: []
    };
  }

  const rules = getAntiCheatRules(manifest.profiles || ['generic'], manifest.extraAntiCheatRules || []);
  const ownedSet = new Set(manifest.ownedFiles.map((p) => normalizeRelPath(p)));
  const lawSet = new Set((manifest.lawFiles || []).map((lf) => normalizeRelPath(lf.path)));
  const allowlist = (manifest.allowlistPaths || []).map((p) => normalizeRelPath(p));
  const symlinkViolationSet = new Set(ownership.symlinkViolations || []);

  /** @type {AntiCheatFinding[]} */
  const findings = [];
  let totalDiffLines = 0;

  /** @type {Map<string, GitStatusEntry>} */
  const entryByPath = new Map();
  for (const entry of ownership.entries) {
    entryByPath.set(entry.path, entry);
  }

  for (const relPath of Array.from(ownedSet).sort(lexCompare)) {
    if (lawSet.has(relPath)) continue;
    const entry = entryByPath.get(relPath);
    const inDiff = ownership.diffPaths.has(relPath);
    const pathInfo = inspectWorkspacePath(cwd, relPath);
    if (pathInfo.kind === 'symlink' || symlinkViolationSet.has(relPath)) {
      findings.push({
        file: relPath,
        line: 1,
        ruleId: 'gate-symlink',
        description: 'Symbolic link is forbidden in ownedFiles (bypasses diff/anti-cheat inspection)',
        snippet:
          pathInfo.kind === 'symlink'
            ? `symlink ${pathInfo.symlinkSegment} -> ${pathInfo.target}`
            : 'git mode 120000 symlink'
      });
      continue;
    }
    if (!entry && !inDiff) continue;

    const skipScan = isAllowlisted(relPath, allowlist);

    if ((entry && entry.status === '??') || !baseline.diffRef || !baseline.headCommit) {
      if (pathInfo.kind !== 'file') continue;
      const content = fs.readFileSync(pathInfo.absPath, 'utf8');
      const rawLines = content.split(/\r?\n/);
      if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
        rawLines.pop();
      }
      totalDiffLines += rawLines.length;
      if (!skipScan) {
        if (scanMode === 'code-aware') {
          const projections = projectFileLines(content, detectLangSyntax(relPath));
          const lineNums = projections.map((_, idx) => idx + 1);
          findings.push(...scanProjectedLinesForAntiCheat(relPath, lineNums, projections, rules));
        } else {
          const numbered = rawLines.map((text, idx) => ({ line: idx + 1, text }));
          findings.push(...scanLinesForAntiCheat(relPath, numbered, rules));
        }
      }
      continue;
    }

    const diffRes = runGit(cwd, ['diff', baseline.diffRef, '--unified=0', '--no-color', '--', relPath]);
    if (diffRes.status !== 0) {
      throw new ConfigError(`git diff failed for ${relPath}: ${diffRes.stderr.trim()}`);
    }
    const parsed = extractAddedLinesFromUnifiedDiff(diffRes.stdout);
    totalDiffLines += parsed.diffLines;
    if (!skipScan && parsed.addedLines.length > 0) {
      if (scanMode === 'code-aware' && pathInfo.kind === 'file') {
        const content = fs.readFileSync(pathInfo.absPath, 'utf8');
        const projections = projectFileLines(content, detectLangSyntax(relPath));
        const addedNums = parsed.addedLines.map((n) => n.line);
        findings.push(...scanProjectedLinesForAntiCheat(relPath, addedNums, projections, rules));
      } else {
        findings.push(...scanLinesForAntiCheat(relPath, parsed.addedLines, rules));
      }
    }
  }

  const overBudget = maxDiff !== null && totalDiffLines > maxDiff;

  return {
    status: findings.length === 0 && !overBudget ? 'CLEAN' : 'VIOLATION',
    scanMode,
    diffLines: totalDiffLines,
    maxDiffLines: maxDiff,
    findings
  };
}

/**
 * Validate loaded manifest schema and invariants.
 * @param {any} raw
 * @returns {LawsManifest}
 */
function validateLawsManifest(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ConfigError('Laws manifest must be a JSON object.');
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new ConfigError(`Unsupported schemaVersion "${raw.schemaVersion}". Expected "${SCHEMA_VERSION}".`);
  }
  if (typeof raw.taskId !== 'string' || !raw.taskId.trim()) {
    throw new ConfigError('Laws manifest requires a non-empty "taskId".');
  }
  if (!Array.isArray(raw.ownedFiles) || raw.ownedFiles.length === 0) {
    throw new ConfigError('Laws manifest requires a non-empty "ownedFiles" array.');
  }
  if (!Array.isArray(raw.lawFiles)) {
    throw new ConfigError('Laws manifest requires a "lawFiles" array.');
  }
  const ownedNorm = raw.ownedFiles.map((/** @type {string} */ p) => normalizeRelPath(p));
  const lawNorm = raw.lawFiles.map((/** @type {FrozenLawFile} */ lf) => {
    if (!lf || typeof lf.path !== 'string' || typeof lf.sha256 !== 'string') {
      throw new ConfigError('Each entry in "lawFiles" must have "path" and "sha256".');
    }
    return normalizeRelPath(lf.path);
  });
  const overlaps = validateDisjointPaths(lawNorm, ownedNorm);
  if (overlaps.length > 0) {
    throw new ConfigError(`Disjoint ownership violation: files appear in both lawFiles and ownedFiles: ${overlaps.join(', ')}`);
  }
  if (raw.scanMode !== undefined && raw.scanMode !== null) {
    parseScanMode(raw.scanMode);
  }
  if (Object.prototype.hasOwnProperty.call(raw, 'baseCommit')) {
    if (raw.baseCommit !== null) {
      if (typeof raw.baseCommit !== 'string' || !/^[a-fA-F0-9]{7,64}$/.test(raw.baseCommit)) {
        throw new ConfigError('Laws manifest "baseCommit" must be a hex commit SHA or null.');
      }
      raw.baseCommit = raw.baseCommit.toLowerCase();
    }
  }
  if (Array.isArray(raw.extraAntiCheatRules)) {
    for (const extra of raw.extraAntiCheatRules) {
      if (extra && typeof extra === 'object' && extra.target !== undefined && extra.target !== null) {
        parseRuleTarget(extra.target);
      }
    }
  }
  return raw;
}

/**
 * Parse argv into a structured map supporting repeated flags and boolean switches.
 * @param {string[]} args
 * @param {Set<string>} booleanFlags
 * @returns {{ flags: Record<string, string[]>, positionals: string[] }}
 */
function parseArgs(args, booleanFlags) {
  /** @type {Record<string, string[]>} */
  const flags = Object.create(null);
  /** @type {string[]} */
  const positionals = [];

  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      const key = token.slice(2, eqIdx);
      const val = token.slice(eqIdx + 1);
      if (!flags[key]) flags[key] = [];
      flags[key].push(val);
      continue;
    }
    const key = token.slice(2);
    if (booleanFlags.has(key)) {
      flags[key] = ['true'];
      continue;
    }
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new ConfigError(`Missing value for flag --${key}`);
    }
    if (!flags[key]) flags[key] = [];
    flags[key].push(next);
    i++;
  }
  return { flags, positionals };
}

/**
 * @param {Record<string, string[]>} flags
 * @param {string} key
 * @returns {string | undefined}
 */
function getOne(flags, key) {
  const arr = Object.hasOwn(flags, key) ? flags[key] : undefined;
  return arr && arr.length > 0 ? arr[arr.length - 1] : undefined;
}

/**
 * Handle `init-laws` CLI subcommand.
 * @param {string[]} args
 * @returns {number}
 */
function cmdInitLaws(args) {
  const { flags } = parseArgs(args, new Set(['json']));
  const cwd = path.resolve(getOne(flags, 'cwd') || process.cwd());
  const jsonOut = Boolean(flags.json);
  const specPath = getOne(flags, 'from-spec');

  /** @type {any} */
  let spec = {};
  if (specPath) {
    spec = readJsonFile(path.resolve(cwd, specPath));
    if (!spec || typeof spec !== 'object') {
      throw new ConfigError('Spec file must contain a JSON object.');
    }
  }

  const taskId = getOne(flags, 'task') || spec.taskId;
  if (!taskId || typeof taskId !== 'string' || !taskId.trim()) {
    throw new ConfigError('init-laws requires --task or spec.taskId.');
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(taskId)) {
    throw new ConfigError(`Invalid taskId "${taskId}". Use alphanumeric, dot, underscore, or hyphen characters.`);
  }

  const playbook = getOne(flags, 'playbook') || spec.playbook || 'feature';
  const profiles = flags.profile ? flags.profile : (Array.isArray(spec.profiles) && spec.profiles.length > 0 ? spec.profiles : ['generic']);

  const rawLawFiles = flags['laws-file'] ? flags['laws-file'] : (Array.isArray(spec.lawFiles) ? spec.lawFiles : []);
  const rawOwnedFiles = flags.owned ? flags.owned : (Array.isArray(spec.ownedFiles) ? spec.ownedFiles : []);
  const rawAllowlist = flags.allowlist ? flags.allowlist : (Array.isArray(spec.allowlistPaths) ? spec.allowlistPaths : []);

  if (!Array.isArray(rawOwnedFiles) || rawOwnedFiles.length === 0) {
    throw new ConfigError('init-laws requires at least one owned file (--owned or spec.ownedFiles).');
  }

  const normLawPaths = Array.from(new Set(rawLawFiles.map((/** @type {string} */ p) => normalizeRelPath(p)))).sort(lexCompare);
  const normOwnedPaths = Array.from(new Set(rawOwnedFiles.map((/** @type {string} */ p) => normalizeRelPath(p)))).sort(lexCompare);
  const normAllowlist = Array.from(new Set(rawAllowlist.map((/** @type {string} */ p) => normalizeRelPath(p)))).sort(lexCompare);

  const overlaps = validateDisjointPaths(normLawPaths, normOwnedPaths);
  if (overlaps.length > 0) {
    throw new ConfigError(`lawFiles and ownedFiles must be strictly disjoint. Overlap: ${overlaps.join(', ')}`);
  }

  const extraRules = Array.isArray(spec.extraAntiCheatRules) ? spec.extraAntiCheatRules : [];
  // Validate profiles & custom rules eagerly before freezing
  getAntiCheatRules(profiles, extraRules);

  const gitSymlinkPaths = getGitSymlinkPaths(cwd);

  /** @type {FrozenLawFile[]} */
  const frozenLawFiles = [];
  for (const relPath of normLawPaths) {
    const info = inspectWorkspacePath(cwd, relPath);
    if (info.kind === 'symlink' || gitSymlinkPaths.has(relPath)) {
      throw new ConfigError(`Cannot freeze symlinked lawFile: ${relPath}`);
    }
    if (info.kind !== 'file') {
      throw new ConfigError(`Cannot freeze missing lawFile: ${relPath}`);
    }
    frozenLawFiles.push({
      path: relPath,
      sha256: sha256File(info.absPath)
    });
  }
  for (const relPath of normOwnedPaths) {
    const info = inspectWorkspacePath(cwd, relPath);
    if (info.kind === 'symlink' || gitSymlinkPaths.has(relPath)) {
      throw new ConfigError(`Cannot declare symlinked ownedFile: ${relPath}`);
    }
  }

  /** @type {VerifyCommand[]} */
  let verifyCommands = Array.isArray(spec.verifyCommands) ? spec.verifyCommands : [];
  if (flags.cmd) {
    verifyCommands = flags.cmd.map((item) => {
      const eq = item.indexOf('=');
      if (eq === -1) {
        return { name: item, cmd: item };
      }
      return { name: item.slice(0, eq).trim(), cmd: item.slice(eq + 1).trim() };
    });
  }

  /** @type {LawClaim[]} */
  let laws = Array.isArray(spec.laws) ? spec.laws : [];
  if (flags.law) {
    laws = flags.law.map((item) => {
      const eq = item.indexOf('=');
      if (eq === -1) {
        throw new ConfigError(`--law must have format ID=STATEMENT, got: ${item}`);
      }
      return { id: item.slice(0, eq).trim(), statement: item.slice(eq + 1).trim() };
    });
  }

  const maxDiffRaw = getOne(flags, 'max-diff-lines');
  const maxDiffLines = maxDiffRaw !== undefined
    ? Number(maxDiffRaw)
    : (typeof spec.maxDiffLines === 'number' ? spec.maxDiffLines : null);

  if (maxDiffLines !== null && (!Number.isInteger(maxDiffLines) || maxDiffLines < 0)) {
    throw new ConfigError(`maxDiffLines must be a non-negative integer, got: ${maxDiffLines}`);
  }

  const scanModeRaw = getOne(flags, 'scan-mode');
  const scanMode = scanModeRaw !== undefined
    ? parseScanMode(scanModeRaw)
    : (spec.scanMode !== undefined && spec.scanMode !== null ? parseScanMode(spec.scanMode) : 'line');

  const baseCommit = isGitRepo(cwd) ? getGitHead(cwd) : null;

  /** @type {LawsManifest} */
  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    playbook,
    createdAt: new Date().toISOString(),
    baseCommit,
    profiles,
    scanMode,
    lawFiles: frozenLawFiles,
    ownedFiles: normOwnedPaths,
    allowlistPaths: normAllowlist,
    extraAntiCheatRules: extraRules,
    laws,
    verifyCommands,
    maxDiffLines
  };

  const outRel = getOne(flags, 'out') || `.proofstack/${taskId}.laws.json`;
  const outAbs = path.resolve(cwd, outRel);
  writeJsonFile(outAbs, manifest);
  const manifestSha = sha256File(outAbs);

  const summary = {
    schemaVersion: SCHEMA_VERSION,
    status: 'LAWS_FROZEN',
    taskId,
    lawsPath: normalizeRelPath(path.relative(cwd, outAbs)),
    lawsManifestSha256: manifestSha,
    baseCommit,
    frozenLawFilesCount: frozenLawFiles.length,
    ownedFilesCount: normOwnedPaths.length
  };

  if (jsonOut) {
    process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  } else {
    process.stdout.write(
      `[proofstack] LAWS_FROZEN task=${taskId} path=${summary.lawsPath} sha256=${manifestSha.slice(0, 12)}... laws=${frozenLawFiles.length} owned=${normOwnedPaths.length}\n`
    );
  }
  return 0;
}

/**
 * Derive default proof output path from laws manifest path.
 * @param {string} lawsAbs
 * @returns {string}
 */
function defaultProofPath(lawsAbs) {
  if (lawsAbs.endsWith('.laws.json')) {
    return lawsAbs.slice(0, -'.laws.json'.length) + '.proof.json';
  }
  return lawsAbs + '.proof.json';
}

/**
 * Handle `verify` CLI subcommand.
 * @param {string[]} args
 * @returns {number}
 */
function cmdVerify(args) {
  const { flags } = parseArgs(args, new Set(['json', 'run-commands-always']));
  const cwd = path.resolve(getOne(flags, 'cwd') || process.cwd());
  const lawsArg = getOne(flags, 'laws');
  const expectedLawsSha = parseExpectedSha256(getOne(flags, 'expected-laws-sha256'));
  const anchorStatus = expectedLawsSha ? 'ANCHORED' : 'UNANCHORED';
  const jsonOut = Boolean(flags.json);
  const runCommandsAlways = Boolean(flags['run-commands-always']);

  if (!lawsArg) {
    throw new ConfigError('verify requires --laws <path>.');
  }

  assertGitRepo(cwd);

  const lawsAbs = path.resolve(cwd, lawsArg);
  const manifest = validateLawsManifest(readJsonFile(lawsAbs));
  const lawsManifestSha256 = sha256File(lawsAbs);

  let relLawsPath = lawsArg;
  try {
    relLawsPath = normalizeRelPath(path.relative(cwd, lawsAbs));
  } catch {
    relLawsPath = path.basename(lawsAbs);
  }

  const gitSymlinkPaths = getGitSymlinkPaths(cwd);
  const lawsIntegrityRaw = checkLawsIntegrity(cwd, manifest.lawFiles, gitSymlinkPaths);
  const violatedLawSet = new Set(lawsIntegrityRaw.violations.map((v) => v.path));
  const intactLawPaths = manifest.lawFiles
    .map((lf) => normalizeRelPath(lf.path))
    .filter((p) => !violatedLawSet.has(p));

  /** @type {{ status: 'INTACT' | 'TAMPERED', violations: Array<{ path: string, reason: string, expectedSha256: string, actualSha256: string | null }> }} */
  const lawsIntegrity = {
    status: lawsIntegrityRaw.status,
    violations: [...lawsIntegrityRaw.violations]
  };
  if (expectedLawsSha && lawsManifestSha256 !== expectedLawsSha) {
    lawsIntegrity.status = 'TAMPERED';
    lawsIntegrity.violations.push({
      path: relLawsPath,
      reason: 'manifest_hash_mismatch',
      expectedSha256: expectedLawsSha,
      actualSha256: lawsManifestSha256
    });
  }

  const baseline = resolveBaseline(cwd, manifest);
  const ownership = checkOwnership(
    cwd,
    manifest.ownedFiles,
    manifest.lawFiles.map((lf) => lf.path),
    intactLawPaths,
    baseline,
    gitSymlinkPaths
  );
  const scanModeFlag = getOne(flags, 'scan-mode');
  const scanMode = scanModeFlag !== undefined
    ? parseScanMode(scanModeFlag)
    : (manifest.scanMode ? parseScanMode(manifest.scanMode) : 'line');
  const antiCheat = checkAntiCheat(cwd, manifest, ownership, baseline, scanMode);

  const staticPassed =
    lawsIntegrity.status === 'INTACT' &&
    ownership.status === 'CLEAN' &&
    antiCheat.status === 'CLEAN';

  /** @type {{ status: 'PASS' | 'FAIL' | 'SKIPPED', skippedReason: string | null, results: Array<{ name: string, cmd: string, exitCode: number, passed: boolean, durationMs: number, stdoutTail: string, stderrTail: string, failureLines?: string[] }> }} */
  const commandsReport = {
    status: 'PASS',
    skippedReason: null,
    results: []
  };

  if (!staticPassed && !runCommandsAlways) {
    commandsReport.status = 'SKIPPED';
    commandsReport.skippedReason = 'static_gates_failed';
  } else {
    const cmds = manifest.verifyCommands || [];
    for (const item of cmds) {
      const started = Date.now();
      const res = spawnSync(item.cmd, {
        cwd,
        shell: true,
        encoding: 'utf8',
        timeout: item.timeoutMs || DEFAULT_CMD_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024
      });
      const durationMs = Date.now() - started;
      const exitCode = res.status === null ? 1 : res.status;
      const passed = exitCode === 0 && !res.error;
      const errMsg = res.error ? `${res.error.message}\n` : '';
      commandsReport.results.push({
        name: item.name || item.cmd,
        cmd: item.cmd,
        exitCode,
        passed,
        durationMs,
        stdoutTail: tailText(res.stdout || '', OUTPUT_TAIL_CHARS),
        stderrTail: tailText(errMsg + (res.stderr || ''), OUTPUT_TAIL_CHARS),
        ...(passed ? {} : { failureLines: failureLinesOf(`${res.stdout || ''}\n${errMsg}${res.stderr || ''}`) })
      });
      if (!passed) {
        commandsReport.status = 'FAIL';
      }
    }
  }

  const verdict = staticPassed && commandsReport.status === 'PASS' ? 'ALL_LAWS_HOLD' : 'GATE_FAILED';
  const fingerprintHead = baseline.baselineMode === 'baseCommit' ? (baseline.headCommit || 'UNBORN') : null;
  const workspaceFingerprint = computeWorkspaceFingerprint(cwd, lawsManifestSha256, ownership.changedFiles, fingerprintHead);

  const proofObj = {
    schemaVersion: SCHEMA_VERSION,
    engine: {
      name: ENGINE_NAME,
      version: ENGINE_VERSION,
      runtime: `node ${process.version}`
    },
    taskId: manifest.taskId,
    verifiedAt: new Date().toISOString(),
    lawsPath: relLawsPath,
    lawsManifestSha256,
    anchorStatus,
    baselineMode: baseline.baselineMode,
    baseCommit: baseline.baselineMode === 'baseCommit' ? (manifest.baseCommit ?? null) : null,
    headCommit: baseline.headCommit,
    verdict,
    workspaceFingerprint,
    shields: {
      lawsIntegrity,
      ownership: {
        status: ownership.status,
        baselineMode: ownership.baselineMode,
        historyStatus: ownership.historyStatus,
        historyReason: ownership.historyReason,
        changedFiles: ownership.changedFiles,
        unauthorizedFiles: ownership.unauthorizedFiles,
        symlinkViolations: ownership.symlinkViolations
      },
      antiCheat,
      commands: commandsReport
    }
  };

  const outAbs = getOne(flags, 'out') ? path.resolve(cwd, /** @type {string} */ (getOne(flags, 'out'))) : defaultProofPath(lawsAbs);
  writeJsonFile(outAbs, proofObj);

  if (jsonOut) {
    process.stdout.write(JSON.stringify(proofObj, null, 2) + '\n');
  } else {
    printVerifySummary(proofObj, outAbs, cwd);
  }

  return verdict === 'ALL_LAWS_HOLD' ? 0 : 1;
}

/**
 * @param {any} proof
 * @param {string} outAbs
 * @param {string} cwd
 */
function printVerifySummary(proof, outAbs, cwd) {
  let outDisplay = outAbs;
  try {
    outDisplay = normalizeRelPath(path.relative(cwd, outAbs));
  } catch {
    outDisplay = outAbs;
  }
  const s = proof.shields;
  const ownershipDetails = [];
  if (s.ownership.unauthorizedFiles.length > 0) {
    ownershipDetails.push(`unauthorized: ${s.ownership.unauthorizedFiles.join(', ')}`);
  }
  if (s.ownership.symlinkViolations && s.ownership.symlinkViolations.length > 0) {
    ownershipDetails.push(`symlinks: ${s.ownership.symlinkViolations.join(', ')}`);
  }
  if (s.ownership.historyStatus === 'DIVERGED' && s.ownership.historyReason) {
    ownershipDetails.push(`history=DIVERGED: ${s.ownership.historyReason}`);
  }
  const lines = [
    `[proofstack] VERDICT=${proof.verdict} task=${proof.taskId} proof=${outDisplay}`,
    `  1. lawsIntegrity : ${s.lawsIntegrity.status}${s.lawsIntegrity.violations.length ? ` (${s.lawsIntegrity.violations.map((/** @type {any} */ v) => `${v.path}:${v.reason}`).join(', ')})` : ''}`,
    `  2. ownership     : ${s.ownership.status}${ownershipDetails.length ? ` (${ownershipDetails.join('; ')})` : ''}`,
    `  3. antiCheat     : ${s.antiCheat.status} (diffLines=${s.antiCheat.diffLines}${s.antiCheat.maxDiffLines !== null ? `/${s.antiCheat.maxDiffLines}` : ''}, findings=${s.antiCheat.findings.length})`,
    `  4. commands      : ${s.commands.status}${s.commands.skippedReason ? ` (${s.commands.skippedReason})` : ''}`
  ];
  if (proof.anchorStatus === 'UNANCHORED') {
    lines.push('[proofstack] WARNING: UNANCHORED run — pass --expected-laws-sha256 <hash> to guard against .laws.json tampering');
  }
  for (const f of s.antiCheat.findings) {
    lines.push(`     - [${f.ruleId}] ${f.file}:${f.line} — ${f.description}`);
  }
  for (const c of s.commands.results) {
    lines.push(`     - cmd[${c.name}]: exit=${c.exitCode} (${c.durationMs}ms)`);
    for (const l of c.failureLines || []) lines.push(`         | ${l}`);
  }
  process.stdout.write(lines.join('\n') + '\n');
}

/**
 * Handle `check-receipt` CLI subcommand.
 * @param {string[]} args
 * @returns {number}
 */
function cmdCheckReceipt(args) {
  const { flags } = parseArgs(args, new Set(['json']));
  const cwd = path.resolve(getOne(flags, 'cwd') || process.cwd());
  const lawsArg = getOne(flags, 'laws');
  const proofArg = getOne(flags, 'proof');
  const expectedLawsSha = parseExpectedSha256(getOne(flags, 'expected-laws-sha256'));
  const anchorStatus = expectedLawsSha ? 'ANCHORED' : 'UNANCHORED';
  const jsonOut = Boolean(flags.json);

  if (!lawsArg || !proofArg) {
    throw new ConfigError('check-receipt requires --laws <path> and --proof <path>.');
  }

  assertGitRepo(cwd);

  const lawsAbs = path.resolve(cwd, lawsArg);
  const proofAbs = path.resolve(cwd, proofArg);

  const manifest = validateLawsManifest(readJsonFile(lawsAbs));
  const proof = readJsonFile(proofAbs);

  if (!proof || typeof proof !== 'object' || proof.schemaVersion !== SCHEMA_VERSION) {
    throw new ConfigError('Invalid or unsupported proof receipt schemaVersion.');
  }

  /** @type {string[]} */
  const reasons = [];

  if (proof.taskId !== manifest.taskId) {
    reasons.push(`taskId mismatch: proof="${proof.taskId}", laws="${manifest.taskId}"`);
  }
  if (proof.verdict !== 'ALL_LAWS_HOLD') {
    reasons.push(`proof verdict is "${proof.verdict}", expected "ALL_LAWS_HOLD"`);
  }

  const currentLawsSha = sha256File(lawsAbs);
  if (expectedLawsSha && currentLawsSha !== expectedLawsSha) {
    reasons.push('laws manifest SHA-256 does not match --expected-laws-sha256');
  }
  if (proof.lawsManifestSha256 !== currentLawsSha) {
    reasons.push('laws manifest file modified after verification');
  }

  const gitSymlinkPaths = getGitSymlinkPaths(cwd);
  const lawsIntegrity = checkLawsIntegrity(cwd, manifest.lawFiles, gitSymlinkPaths);
  if (lawsIntegrity.status !== 'INTACT') {
    reasons.push(`lawFiles tampered: ${lawsIntegrity.violations.map((v) => `${v.path}:${v.reason}`).join(', ')}`);
  }
  const violatedLawSet = new Set(lawsIntegrity.violations.map((v) => v.path));
  const intactLawPaths = manifest.lawFiles
    .map((lf) => normalizeRelPath(lf.path))
    .filter((p) => !violatedLawSet.has(p));

  const baseline = resolveBaseline(cwd, manifest);
  if (!baseline.historyValid && baseline.historyReason) {
    reasons.push(baseline.historyReason);
  }
  if (proof.baselineMode && proof.baselineMode !== baseline.baselineMode) {
    reasons.push(`baselineMode mismatch: proof="${proof.baselineMode}", current="${baseline.baselineMode}"`);
  }

  const ownership = checkOwnership(
    cwd,
    manifest.ownedFiles,
    manifest.lawFiles.map((lf) => lf.path),
    intactLawPaths,
    baseline,
    gitSymlinkPaths
  );
  if (ownership.unauthorizedFiles.length > 0) {
    reasons.push(`unauthorized workspace edits: ${ownership.unauthorizedFiles.join(', ')}`);
  }
  if (ownership.symlinkViolations.length > 0) {
    reasons.push(`symlink violations: ${ownership.symlinkViolations.join(', ')}`);
  }

  const fingerprintHead = baseline.baselineMode === 'baseCommit' ? (baseline.headCommit || 'UNBORN') : null;
  const currentFingerprint = computeWorkspaceFingerprint(cwd, currentLawsSha, ownership.changedFiles, fingerprintHead);
  if (proof.workspaceFingerprint !== currentFingerprint) {
    reasons.push('workspaceFingerprint mismatch: files changed after proof receipt was issued');
  }

  const status = reasons.length === 0 ? 'VALID' : 'STALE_OR_INVALID';
  const result = {
    schemaVersion: SCHEMA_VERSION,
    status,
    taskId: manifest.taskId,
    baselineMode: baseline.baselineMode,
    anchorStatus,
    reasons
  };

  if (jsonOut) {
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  } else {
    process.stdout.write(
      `[proofstack] RECEIPT=${status} task=${manifest.taskId}${reasons.length ? ` reasons=[${reasons.join('; ')}]` : ''}\n`
    );
    if (anchorStatus === 'UNANCHORED') {
      process.stdout.write(
        '[proofstack] WARNING: UNANCHORED run — pass --expected-laws-sha256 <hash> to guard against .laws.json tampering\n'
      );
    }
  }

  return status === 'VALID' ? 0 : 1;
}

/**
 * Handle `profiles` CLI subcommand.
 * @param {string[]} args
 * @returns {number}
 */
function cmdProfiles(args) {
  const { flags } = parseArgs(args, new Set(['json']));
  const jsonOut = Boolean(flags.json);

  if (jsonOut) {
    process.stdout.write(JSON.stringify({ schemaVersion: SCHEMA_VERSION, profiles: BUILTIN_PROFILES }, null, 2) + '\n');
  } else {
    for (const [name, rules] of Object.entries(BUILTIN_PROFILES)) {
      process.stdout.write(`${name}: ${rules.map((r) => r.id).join(', ')}\n`);
    }
  }
  return 0;
}

function printUsage() {
  process.stdout.write(
    [
      'proofstack deterministic gate engine (Protocol v1)',
      '',
      'Usage:',
      '  gate.mjs init-laws --from-spec <spec.json> [--scan-mode line|code-aware] [--out <laws.json>] [--cwd <dir>] [--json]',
      '  gate.mjs verify --laws <laws.json> [--expected-laws-sha256 <sha256>] [--scan-mode line|code-aware] [--out <proof.json>] [--cwd <dir>] [--run-commands-always] [--json]',
      '  gate.mjs check-receipt --laws <laws.json> --proof <proof.json> [--expected-laws-sha256 <sha256>] [--cwd <dir>] [--json]',
      '  gate.mjs profiles [--json]',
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
    if (subcommand === 'init-laws') return cmdInitLaws(rest);
    if (subcommand === 'verify') return cmdVerify(rest);
    if (subcommand === 'check-receipt') return cmdCheckReceipt(rest);
    if (subcommand === 'profiles') return cmdProfiles(rest);
    throw new ConfigError(`Unknown subcommand "${subcommand}". Run with --help for usage.`);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[proofstack] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[proofstack] INTERNAL_ERROR: ${msg}\n`);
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
