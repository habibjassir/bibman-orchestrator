#!/usr/bin/env node
// @ts-check

/**
 * Bibman repo map (zero dependencies, zero tokens) — ADR 005, E4.
 *
 * Writes a compact map of the repository: every tracked file grouped by folder, with the exported symbols of
 * source files, cut to a size budget. The coordinator runs it once before exploring and gives explorers the
 * map's path, so they start from it instead of spending steps listing folders and grepping for symbols.
 *
 * Files come from `git ls-files` (tracked and untracked but not ignored), or, when the folder is not a git
 * repository, from a walk that skips dependency and build folders. Paths are always relative.
 *
 * Usage: node repo-map.mjs [--root <dir>] [--out <file>] [--max-bytes <n>] [--json]
 *   --out        write the map there and print one summary line (default: print the map)
 *   --max-bytes  size budget of the map (default 12000); files past it are counted, not listed
 * Exit codes: 0 = done, 2 = usage error.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_MAX_BYTES = 12000;
const MAX_SCAN_BYTES = 512 * 1024;
const MAX_SYMBOLS_PER_FILE = 12;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', 'target', 'vendor', '.venv', 'venv', '__pycache__', '.bibman', '.proofstack', '.next', 'coverage']);

/**
 * Indentation is `[ \t]*`, never `\s*`: `\s` also matches newlines, which makes a file of blank lines quadratic.
 * @type {Array<{ exts: string[], patterns: RegExp[] }>}
 */
const LANGUAGES = [
  {
    exts: ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'],
    patterns: [
      /^export\s+(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm,
      /^export\s*\{([^}]*)\}/gm
    ]
  },
  { exts: ['.py'], patterns: [/^(?:async\s+)?def\s+([A-Za-z]\w*)/gm, /^class\s+([A-Za-z]\w*)/gm] },
  { exts: ['.go'], patterns: [/^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/gm, /^type\s+([A-Z]\w*)/gm] },
  { exts: ['.rs'], patterns: [/^[ \t]*pub(?:\([^)]*\))?\s+(?:async\s+)?(?:fn|struct|enum|trait|type|const|mod)\s+([A-Za-z_]\w*)/gm] },
  {
    exts: ['.java', '.kt', '.cs', '.swift', '.scala'],
    patterns: [/^[ \t]*(?:public|open|internal)\s+(?:(?:static|final|abstract|sealed|partial|data)\s+)*(?:class|interface|enum|record|object|struct)\s+([A-Za-z_]\w*)/gm]
  },
  { exts: ['.rb'], patterns: [/^[ \t]*(?:class|module)\s+([A-Z]\w*)/gm] },
  { exts: ['.php'], patterns: [/^[ \t]*(?:final\s+|abstract\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/gm, /^function\s+([A-Za-z_]\w*)/gm] }
];

/**
 * Exported symbols of one source file, in order of appearance, without duplicates.
 * @param {string} file relative path, for its extension
 * @param {string} content
 * @returns {string[]}
 */
export function symbolsOf(file, content) {
  const ext = path.extname(file).toLowerCase();
  const lang = LANGUAGES.find((l) => l.exts.includes(ext));
  if (!lang) return [];
  /** @type {Array<{ at: number, name: string }>} */
  const found = [];
  for (const re of lang.patterns) {
    re.lastIndex = 0;
    for (const m of content.matchAll(re)) {
      const at = m.index ?? 0;
      if (re.source.startsWith('^export\\s*\\{')) {
        for (const part of m[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/).pop() || '';
          if (/^[A-Za-z_$][\w$]*$/.test(name)) found.push({ at, name });
        }
      } else {
        found.push({ at, name: m[1] });
      }
    }
  }
  found.sort((a, b) => a.at - b.at);
  return Array.from(new Set(found.map((f) => f.name)));
}

/**
 * Relative paths of the repository's files, sorted.
 * @param {string} root
 * @returns {string[]}
 */
export function listFiles(root) {
  const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (git.status === 0 && typeof git.stdout === 'string') {
    return git.stdout
      .split('\0')
      .filter(Boolean)
      // .gitignore already decides what to leave out; run scratch is dropped even when not ignored.
      .filter((f) => !f.split('/').some((part) => part === '.bibman' || part === '.proofstack'))
      .sort();
  }
  /** @type {string[]} */
  const out = [];
  /** @param {string} rel */
  const walk = (rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(child);
      } else if (e.isFile()) {
        out.push(child);
      }
    }
  };
  walk('');
  return out.sort();
}

/**
 * Build the map text within a size budget.
 * @param {string} root
 * @param {{ maxBytes?: number, files?: string[] }} [opts]
 * @returns {{ text: string, files: number, listed: number, bytes: number }}
 */
export function buildRepoMap(root, opts = {}) {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const files = opts.files || listFiles(root);
  /** @type {Map<string, string[]>} */
  const byDir = new Map();
  for (const f of files) {
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : './';
    const list = byDir.get(dir) || [];
    list.push(f);
    byDir.set(dir, list);
  }
  const header = `# Repo map (${files.length} files)\n\nFolders, files and exported symbols. Read a file only when its row points to what you need.\n`;
  /** @type {string[]} */
  const lines = [header];
  let bytes = Buffer.byteLength(header);
  let listed = 0;
  let full = false;
  for (const [dir, dirFiles] of byDir) {
    if (full) break;
    const dirLine = `\n## ${dir}\n`;
    if (bytes + Buffer.byteLength(dirLine) > maxBytes) {
      full = true;
      break;
    }
    lines.push(dirLine);
    bytes += Buffer.byteLength(dirLine);
    /** @type {string[]} */
    const plain = [];
    for (const f of dirFiles) {
      const name = f.slice(dir === './' ? 0 : dir.length);
      let symbols = [];
      try {
        const abs = path.join(root, f);
        const st = fs.statSync(abs);
        if (st.size <= MAX_SCAN_BYTES) symbols = symbolsOf(f, fs.readFileSync(abs, 'utf8'));
      } catch {
        // unreadable: listed without symbols
      }
      if (symbols.length === 0) {
        plain.push(name);
        continue;
      }
      const shown = symbols.slice(0, MAX_SYMBOLS_PER_FILE).join(', ') + (symbols.length > MAX_SYMBOLS_PER_FILE ? `, … +${symbols.length - MAX_SYMBOLS_PER_FILE}` : '');
      const line = `- ${name}: ${shown}\n`;
      if (bytes + Buffer.byteLength(line) > maxBytes) {
        full = true;
        break;
      }
      lines.push(line);
      bytes += Buffer.byteLength(line);
      listed += 1;
    }
    if (!full && plain.length > 0) {
      const line = `- ${plain.join(', ')}\n`;
      if (bytes + Buffer.byteLength(line) > maxBytes) {
        full = true;
      } else {
        lines.push(line);
        bytes += Buffer.byteLength(line);
        listed += plain.length;
      }
    }
  }
  if (listed < files.length) {
    const tail = `\n… ${files.length - listed} more files not shown (size budget ${maxBytes} bytes).\n`;
    lines.push(tail);
    bytes += Buffer.byteLength(tail);
  }
  return { text: lines.join(''), files: files.length, listed, bytes };
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  /** @type {Record<string, string>} */
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') flags.json = 'true';
    else if (['--root', '--out', '--max-bytes'].includes(a) && argv[i + 1] !== undefined) flags[a.slice(2)] = argv[(i += 1)];
    else {
      process.stderr.write(`[repo-map] unknown argument "${a}". Usage: node repo-map.mjs [--root <dir>] [--out <file>] [--max-bytes <n>] [--json]\n`);
      return 2;
    }
  }
  const maxBytes = flags['max-bytes'] !== undefined ? Number(flags['max-bytes']) : DEFAULT_MAX_BYTES;
  if (!Number.isInteger(maxBytes) || maxBytes < 500) {
    process.stderr.write('[repo-map] --max-bytes must be a whole number of at least 500.\n');
    return 2;
  }
  const root = path.resolve(flags.root || process.cwd());
  const map = buildRepoMap(root, { maxBytes });
  if (flags.out) {
    const out = path.resolve(root, flags.out);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, map.text, 'utf8');
    const rel = path.relative(root, out).replace(/\\/g, '/');
    const summary = { files: map.files, listed: map.listed, bytes: map.bytes, out: rel };
    process.stdout.write(flags.json ? JSON.stringify(summary) + '\n' : `repo-map: ${map.listed} of ${map.files} files, ${map.bytes} bytes -> ${rel}\n`);
  } else {
    process.stdout.write(flags.json ? JSON.stringify({ files: map.files, listed: map.listed, bytes: map.bytes, text: map.text }) + '\n' : map.text);
  }
  return 0;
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
  process.exitCode = main(process.argv.slice(2));
}
