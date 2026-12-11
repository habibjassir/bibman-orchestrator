#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import {
  ConfigError,
  buildEvidenceBundle,
  buildParityMatrix,
  extractCommandExecs,
  extractDictLookups,
  extractFsOps,
  extractInputEntries,
  extractValidatedFields,
  extractWorkspaceFacts,
  isLikelyFixturePath,
  maskSensitiveExcerpt,
  normalizeSafeRelPath,
  redactHomePath,
  validateVerdicts
} from './facts.mjs';

export {
  ConfigError,
  buildEvidenceBundle,
  buildParityMatrix,
  extractCommandExecs,
  extractDictLookups,
  extractFsOps,
  extractInputEntries,
  extractValidatedFields,
  extractWorkspaceFacts,
  isLikelyFixturePath,
  maskSensitiveExcerpt,
  normalizeSafeRelPath,
  redactHomePath,
  validateVerdicts
};

/**
 * @typedef {'secrets-privacy' | 'ci-workflows' | 'code-sinks'} ScanCategory
 * @typedef {'Critical' | 'High' | 'Medium' | 'Low'} SeverityHint
 * @typedef {{
 *   ruleId: string,
 *   category: ScanCategory,
 *   severityHint: SeverityHint,
 *   verificationStatus: 'CANDIDATE_REQUIRES_DISPROOF',
 *   file: string,
 *   line: number,
 *   title: string,
 *   disproofQuestion: string,
 *   maskedExcerpt: string,
 *   likelyFixture?: boolean
 * }} CandidatePointer
 */

const VALID_CATEGORIES = /** @type {const} */ (['secrets-privacy', 'ci-workflows', 'code-sinks']);
const VALID_CATEGORY_SET = new Set(/** @type {readonly string[]} */ (VALID_CATEGORIES));

const CODE_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.rb',
  '.php',
  '.sh',
  '.ps1'
]);

const IGNORED_DIRS = new Set(['.git', 'node_modules', 'target', 'dist', 'dist-plugin', '.proofstack']);

const SECRET_PATTERNS = [
  /\bgh[pousr]_[A-Za-z0-9_]{30,}\b/g,
  /\b(?:AKIA|ASIA)(?!IOSFODNN7EXAMPLE\b)[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{20,}\b/g,
  /\b(?:sk-(?:proj-|live-)?[A-Za-z0-9_-]{24,}|(?:sk|rk)_live_[0-9A-Za-z]{20,})\b/g
];

const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/;

const WIN_USER_PATH_RE =
  /[A-Za-z]:(?:\\{1,2}|\/)[Uu]sers(?:\\{1,2}|\/)(?!Public\b|Default\b|All Users\b|<)([A-Za-z0-9][A-Za-z0-9._-]*)/g;
const MAC_USER_PATH_RE = /(?<![A-Za-z0-9_:])\/Users\/(?!Shared\b|<)([A-Za-z0-9][A-Za-z0-9._-]*)\//g;
const LINUX_USER_PATH_RE =
  /(?<![A-Za-z0-9_:])\/home\/(?!runner\b|ubuntu\b|node\b|nonroot\b|debian\b|<)([A-Za-z0-9][A-Za-z0-9._-]*)\//g;

const UNTRUSTED_GH_EXPR_RE =
  /\$\{\{\s*github\.(?:head_ref|event\.(?:issue\.(?:title|body)|pull_request\.(?:title|body)|comment\.body|review\.body|discussion\.(?:title|body)|head_commit\.message|commits\[[^\]]*\]\.message))\s*\}\}/;

/**
 * Scan a single file's text and return deterministic `file:line` candidate pointers for adversarial triage.
 * @param {string} relPath
 * @param {string} content
 * @param {{ categories?: Set<string>, onlyLines?: Set<number> | null }} [opts]
 * @returns {CandidatePointer[]}
 */
export function scanFileContent(relPath, content, opts = {}) {
  const normPath = relPath.replace(/\\/g, '/');
  const activeCategories = opts.categories || VALID_CATEGORY_SET;
  const onlyLines = opts.onlyLines || null;
  /** @type {CandidatePointer[]} */
  const pointers = [];

  /**
   * @param {number} lineNo
   * @returns {boolean}
   */
  const lineAllowed = (lineNo) => !onlyLines || onlyLines.has(lineNo);

  /**
   * @param {{
   *   ruleId: string,
   *   category: ScanCategory,
   *   severityHint: SeverityHint,
   *   line: number,
   *   title: string,
   *   disproofQuestion: string,
   *   rawLine: string
   * }} item
   */
  const emit = (item) => {
    if (!activeCategories.has(item.category)) return;
    if (!lineAllowed(item.line)) return;
    pointers.push({
      ruleId: item.ruleId,
      category: item.category,
      severityHint: item.severityHint,
      verificationStatus: 'CANDIDATE_REQUIRES_DISPROOF',
      file: normPath,
      line: item.line,
      title: item.title,
      disproofQuestion: item.disproofQuestion,
      maskedExcerpt: maskSensitiveExcerpt(item.rawLine)
    });
  };

  const lines = content.split(/\r?\n/);
  const baseName = path.posix.basename(normPath);

  // 1. Tracked sensitive filenames (.env*, private key files)
  if (activeCategories.has('secrets-privacy')) {
    const isEnvSecretFile =
      (baseName === '.env' || baseName.startsWith('.env.')) &&
      !/\.(?:example|sample|template|dist|schema)$/i.test(baseName);
    const isKeyFile =
      baseName === 'id_rsa' ||
      baseName === 'id_ed25519' ||
      /\.(?:pem|p12|pfx|key)$/i.test(baseName);

    if (isEnvSecretFile || isKeyFile) {
      emit({
        ruleId: 'SEC-TRACKED-ENV-OR-CRED',
        category: 'secrets-privacy',
        severityHint: 'High',
        line: 1,
        title: `Sensitive credential or environment file tracked in repository (${baseName})`,
        disproofQuestion:
          'Verify whether this tracked file holds real or active environment credentials rather than a public certificate or dummy fixture.',
        rawLine: lines[0] || baseName
      });
    }
  }

  // Line-by-line Secrets & Privacy scan
  if (activeCategories.has('secrets-privacy')) {
    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      if (!lineAllowed(lineNo)) continue;
      const line = lines[idx];

      if (PEM_PRIVATE_KEY_RE.test(line)) {
        emit({
          ruleId: 'SEC-PRIVATE-KEY',
          category: 'secrets-privacy',
          severityHint: 'Critical',
          line: lineNo,
          title: 'PEM private key header detected',
          disproofQuestion:
            'Confirm whether an actual private key block follows this header or if the line is a regex/detector literal.',
          rawLine: line
        });
      }

      let matchedToken = false;
      for (const re of SECRET_PATTERNS) {
        re.lastIndex = 0;
        if (re.test(line)) {
          matchedToken = true;
          break;
        }
      }
      if (matchedToken) {
        emit({
          ruleId: 'SEC-SECRET-TOKEN',
          category: 'secrets-privacy',
          severityHint: 'Critical',
          line: lineNo,
          title: 'High-confidence API token or cloud access key prefix detected',
          disproofQuestion:
            'Verify whether this value is a live/committed secret vs. a synthetic unit-test fixture or documentation placeholder.',
          rawLine: line
        });
      }

      WIN_USER_PATH_RE.lastIndex = 0;
      MAC_USER_PATH_RE.lastIndex = 0;
      LINUX_USER_PATH_RE.lastIndex = 0;
      if (WIN_USER_PATH_RE.test(line) || MAC_USER_PATH_RE.test(line) || LINUX_USER_PATH_RE.test(line)) {
        emit({
          ruleId: 'SEC-LOCAL-WORKSTATION-PATH',
          category: 'secrets-privacy',
          severityHint: 'Medium',
          line: lineNo,
          title: 'Hardcoded workstation home directory path detected',
          disproofQuestion:
            'Verify whether this leaks a developer username/workstation path in production/docs or is an intentional synthetic test input.',
          rawLine: line
        });
      }
    }
  }

  // 2. GitHub Actions CI workflow checks
  const isGhWorkflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(normPath);
  if (isGhWorkflow && activeCategories.has('ci-workflows')) {
    const hasPullRequestTarget = /\bpull_request_target\s*:/.test(content);
    let hasPermissionsDecl = false;
    let inRunBlock = false;
    let runKeyIndent = 0;

    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      const line = lines[idx];
      const trimmed = line.trim();

      if (/^\s*permissions\s*:/.test(line)) {
        hasPermissionsDecl = true;
        if (/^\s*permissions\s*:\s*write-all\b/.test(line)) {
          emit({
            ruleId: 'CI-BROAD-OR-MISSING-PERMISSIONS',
            category: 'ci-workflows',
            severityHint: 'High',
            line: lineNo,
            title: 'Overly broad GITHUB_TOKEN permissions (write-all)',
            disproofQuestion:
              'Check whether the job genuinely requires write-all instead of minimal scoped job-level permissions.',
            rawLine: line
          });
        }
      }

      if (hasPullRequestTarget && /github\.event\.pull_request\.head\.(?:sha|ref)\b/.test(line)) {
        emit({
          ruleId: 'CI-PULL-REQUEST-TARGET-CHECKOUT',
          category: 'ci-workflows',
          severityHint: 'Critical',
          line: lineNo,
          title: 'Untrusted PR head checked out inside pull_request_target workflow',
          disproofQuestion:
            'Verify whether subsequent steps execute any code, scripts, build hooks, or package managers from the checked-out PR head with base repo secrets/write token.',
          rawLine: line
        });
      }

      const usesMatch = /^\s*(?:-\s*)?uses:\s*([A-Za-z0-9_.-]+)\/([^@\s#]+)@([^\s#]+)/.exec(line);
      if (usesMatch) {
        const owner = usesMatch[1];
        const ref = usesMatch[3];
        const isFirstParty = owner === 'actions' || owner === 'github';
        const isPinnedSha = /^[0-9a-f]{40}$/.test(ref);
        if (!isFirstParty && !isPinnedSha) {
          emit({
            ruleId: 'CI-UNPINNED-THIRD-PARTY-ACTION',
            category: 'ci-workflows',
            severityHint: 'Medium',
            line: lineNo,
            title: `Third-party GitHub Action not pinned to full 40-char commit SHA (${owner}/${usesMatch[2]}@${ref})`,
            disproofQuestion:
              'Verify whether the workflow runs with privileged tokens/secrets where mutable tag hijacking poses supply-chain risk.',
            rawLine: line
          });
        }
      }

      // Track YAML `run:` scalar vs multiline block indentation so `env:` indirection is NOT misflagged
      if (trimmed && !trimmed.startsWith('#')) {
        const keyIndentMatch = /^(\s*(?:-\s+)?)/.exec(line);
        const effectiveCol = keyIndentMatch ? keyIndentMatch[1].length : 0;
        if (inRunBlock && effectiveCol <= runKeyIndent) {
          inRunBlock = false;
        }
      }

      const runStart = /^(\s*(?:-\s+)?)run:\s*(.*)$/.exec(line);
      if (runStart) {
        const col = runStart[1].length;
        const rhs = runStart[2].trim();
        if (rhs.startsWith('|') || rhs.startsWith('>')) {
          inRunBlock = true;
          runKeyIndent = col;
        } else {
          inRunBlock = false;
          if (UNTRUSTED_GH_EXPR_RE.test(rhs)) {
            emit({
              ruleId: 'CI-UNTRUSTED-EXPR-IN-RUN',
              category: 'ci-workflows',
              severityHint: 'Critical',
              line: lineNo,
              title: 'Untrusted GitHub event expression interpolated directly into shell run command',
              disproofQuestion:
                'Confirm that ${{ ... }} expands before shell parsing here, allowing attacker-controlled PR/issue text to inject arbitrary shell commands unless moved to an env: variable.',
              rawLine: line
            });
          }
        }
      } else if (inRunBlock && UNTRUSTED_GH_EXPR_RE.test(line)) {
        emit({
          ruleId: 'CI-UNTRUSTED-EXPR-IN-RUN',
          category: 'ci-workflows',
          severityHint: 'Critical',
          line: lineNo,
          title: 'Untrusted GitHub event expression interpolated inside multiline shell run block',
          disproofQuestion:
            'Confirm that ${{ ... }} expands directly inside the run script rather than through a quoted environment variable.',
          rawLine: line
        });
      }
    }

    if (!hasPermissionsDecl && lines.length > 0) {
      emit({
        ruleId: 'CI-BROAD-OR-MISSING-PERMISSIONS',
        category: 'ci-workflows',
        severityHint: 'Medium',
        line: 1,
        title: 'GitHub Actions workflow omits explicit top-level or job-level permissions block',
        disproofQuestion:
          'Check whether repository default GITHUB_TOKEN permissions could grant unintended write access when permissions: is omitted.',
        rawLine: lines[0]
      });
    }
  }

  // 3. Code Sink Candidate Pointers
  const ext = path.posix.extname(normPath).toLowerCase();
  if (CODE_EXTENSIONS.has(ext) && activeCategories.has('code-sinks')) {
    for (let idx = 0; idx < lines.length; idx++) {
      const lineNo = idx + 1;
      if (!lineAllowed(lineNo)) continue;
      const line = lines[idx];
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
        continue;
      }

      if (
        /\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{/.test(line) ||
        /\bsubprocess\.(?:run|Popen|call|check_output)\b[^\n]*\bshell\s*=\s*True\b/.test(line) ||
        /\bCommand::new\(\s*"(?:sh|bash|cmd|powershell)"\s*\)/.test(line)
      ) {
        emit({
          ruleId: 'SINK-SHELL-INTERPOLATION',
          category: 'code-sinks',
          severityHint: 'High',
          line: lineNo,
          title: 'Shell command execution with dynamic interpolation or shell=True',
          disproofQuestion:
            'Trace callers to verify whether any external, CLI, git, or user-controlled value reaches this shell command without argument-array separation.',
          rawLine: line
        });
      }

      if (/\beval\s*\(/.test(line) || /\bnew\s+Function\s*\(/.test(line) || /\bpickle\.loads?\s*\(/.test(line)) {
        emit({
          ruleId: 'SINK-DYNAMIC-CODE-EXEC',
          category: 'code-sinks',
          severityHint: 'High',
          line: lineNo,
          title: 'Dynamic code evaluation or unsafe deserialization sink',
          disproofQuestion:
            'Trace all inputs reaching this sink to confirm whether untrusted data can control evaluated code or serialized payloads.',
          rawLine: line
        });
      }

      if (
        /\brejectUnauthorized\s*:\s*false\b/.test(line) ||
        /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0/.test(line) ||
        /\bInsecureSkipVerify\s*:\s*true\b/.test(line)
      ) {
        emit({
          ruleId: 'SINK-TLS-VERIFICATION-DISABLED',
          category: 'code-sinks',
          severityHint: 'High',
          line: lineNo,
          title: 'TLS certificate validation explicitly disabled',
          disproofQuestion:
            'Verify whether this code runs in production network paths (enabling MITM) or is strictly isolated to a local loopback test harness.',
          rawLine: line
        });
      }

      if (
        /\bdangerouslySetInnerHTML\b/.test(line) ||
        /\.innerHTML\s*=/.test(line) ||
        /`\s*(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/i.test(line)
      ) {
        emit({
          ruleId: 'SINK-UNSAFE-HTML-OR-SQL',
          category: 'code-sinks',
          severityHint: 'High',
          line: lineNo,
          title: 'Raw HTML injection or interpolated SQL query sink',
          disproofQuestion:
            'Trace dataflow to verify whether interpolated expressions are untrusted inputs bypassing parameterized queries or HTML sanitization.',
          rawLine: line
        });
      }
    }
  }

  return pointers;
}

/**
 * Extract added line numbers per file from `git diff --unified=0` output.
 * @param {string} unifiedDiff
 * @returns {Map<string, Set<number>>}
 */
export function parseAddedLinesFromDiff(unifiedDiff) {
  /** @type {Map<string, Set<number>>} */
  const fileLines = new Map();
  /** @type {string | null} */
  let currentFile = null;
  let currentNewLine = 0;

  for (const line of unifiedDiff.split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const rawTarget = line.slice(4).trim();
      if (rawTarget === '/dev/null') {
        currentFile = null;
      } else {
        currentFile = rawTarget.startsWith('b/') ? rawTarget.slice(2) : rawTarget;
        if (!fileLines.has(currentFile)) {
          fileLines.set(currentFile, new Set());
        }
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      currentNewLine = Number(hunk[1]);
      continue;
    }
    if (!currentFile) continue;
    if (line.startsWith('+') && !line.startsWith('+++')) {
      const set = fileLines.get(currentFile);
      if (set) set.add(currentNewLine);
      currentNewLine += 1;
    } else if (!line.startsWith('-') && !line.startsWith('\\')) {
      currentNewLine += 1;
    }
  }
  return fileLines;
}

/**
 * Fallback recursive directory walk when workspace is not a git repository.
 * @param {string} rootDir
 * @param {string} currentDir
 * @param {string[]} out
 */
function walkNonIgnoredFiles(rootDir, currentDir, out) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      walkNonIgnoredFiles(rootDir, path.join(currentDir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, path.join(currentDir, entry.name)).replace(/\\/g, '/'));
    }
  }
}

const SEVERITY_ORDER = Object.freeze({ Critical: 0, High: 1, Medium: 2, Low: 3 });

/**
 * @param {string} relFile
 * @param {string[] | undefined} prefixes normalized relative path prefixes (directory or file)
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
 * Group key for summary slices: the first `depth` directory segments (files at the root map to ".").
 * @param {string} relFile
 * @param {number} depth
 */
function sliceKeyFor(relFile, depth) {
  const dirs = relFile.split('/').slice(0, -1);
  return dirs.length === 0 ? '.' : dirs.slice(0, depth).join('/');
}

/**
 * Compact, excerpt-free summary of a scan for a coordinator: totals plus one row per directory slice.
 * Detailed pointers for a slice are fetched with `scan --path <slice> --json`.
 * @param {ReturnType<typeof scanWorkspace>} result
 * @param {{ depth?: number }} [opts]
 */
export function summarizeScan(result, opts = {}) {
  const depth = opts.depth ?? 2;
  /** @type {Map<string, { path: string, pointers: number, fixturePointers: number, bySeverity: Record<string, number>, byCategory: Record<string, number> }>} */
  const slices = new Map();
  /** @type {Record<string, number>} */
  const bySeverity = Object.assign(Object.create(null), { Critical: 0, High: 0, Medium: 0, Low: 0 });
  let fixturePointers = 0;
  for (const p of result.pointers) {
    const key = sliceKeyFor(p.file, depth);
    let s = slices.get(key);
    if (!s) {
      s = {
        path: key,
        pointers: 0,
        fixturePointers: 0,
        bySeverity: Object.assign(Object.create(null), { Critical: 0, High: 0, Medium: 0, Low: 0 }),
        byCategory: Object.create(null)
      };
      slices.set(key, s);
    }
    s.pointers += 1;
    if (Object.hasOwn(s.bySeverity, p.severityHint)) s.bySeverity[p.severityHint] += 1;
    const prevCat = Object.hasOwn(s.byCategory, p.category) ? s.byCategory[p.category] : 0;
    s.byCategory[p.category] = prevCat + 1;
    if (Object.hasOwn(bySeverity, p.severityHint)) bySeverity[p.severityHint] += 1;
    if (p.likelyFixture) {
      s.fixturePointers += 1;
      fixturePointers += 1;
    }
  }
  const sliceList = Array.from(slices.values()).sort(
    (a, b) =>
      b.bySeverity.Critical - a.bySeverity.Critical ||
      b.bySeverity.High - a.bySeverity.High ||
      b.pointers - a.pointers ||
      a.path.localeCompare(b.path)
  );
  return {
    schemaVersion: result.schemaVersion,
    mode: result.mode,
    workspace: result.workspace,
    summary: true,
    note: 'Excerpt-free summary. Fetch detailed pointers per slice with: scan --path <slice> --json (optionally --max-pointers N).',
    filesScanned: result.filesScanned,
    pointersCount: result.pointersCount,
    fixturePointers,
    byCategory: result.byCategory,
    bySeverity,
    slices: sliceList
  };
}

/**
 * Keep the highest-severity pointers (non-fixture before fixture, then file/line order) and report what was omitted.
 * @param {ReturnType<typeof scanWorkspace>} result
 * @param {number} maxPointers
 */
export function capPointers(result, maxPointers) {
  if (result.pointers.length <= maxPointers) {
    return { ...result, truncated: false, omittedPointers: 0 };
  }
  const rankOf = (sev) => (Object.hasOwn(SEVERITY_ORDER, sev) ? SEVERITY_ORDER[sev] : 99);
  const ranked = [...result.pointers].sort(
    (a, b) =>
      rankOf(a.severityHint) - rankOf(b.severityHint) ||
      Number(Boolean(a.likelyFixture)) - Number(Boolean(b.likelyFixture)) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line
  );
  return {
    ...result,
    pointers: ranked.slice(0, maxPointers),
    truncated: true,
    omittedPointers: result.pointers.length - maxPointers
  };
}

/**
 * Strip verbose excerpts and repetitive disproof questions for compact coordinator consumption.
 * @param {ReturnType<typeof scanWorkspace>} result
 */
export function compactPointers(result) {
  return {
    ...result,
    compact: true,
    pointers: result.pointers.map(
      ({ ruleId, category, severityHint, verificationStatus, file, line, title, likelyFixture }) => ({
        ruleId,
        category,
        severityHint,
        verificationStatus,
        file,
        line,
        title,
        ...(likelyFixture ? { likelyFixture } : {})
      })
    )
  };
}

/**
 * Perform a strictly read-only 0-token static scan over a workspace or `--diff <gitRef>`.
 * @param {string} workspaceDir
 * @param {{ diffRef?: string, categories?: Set<string>, pathPrefixes?: string[], excludeFixtures?: boolean }} [opts]
 */
export function scanWorkspace(workspaceDir, opts = {}) {
  const absWs = path.resolve(workspaceDir);
  if (!fs.existsSync(absWs)) {
    throw new ConfigError(`Workspace directory does not exist: ${redactHomePath(absWs)}`);
  }

  /** @type {Map<string, Set<number>> | null} */
  let diffLineMap = null;
  /** @type {string[]} */
  let targetRelFiles = [];

  if (opts.diffRef !== undefined) {
    const cleanRef = opts.diffRef.trim();
    if (!cleanRef || cleanRef.startsWith('-')) {
      throw new ConfigError(`Invalid --diff git reference "${opts.diffRef}" (must not be empty or start with "-").`);
    }
    const diffRes = spawnSync('git', ['diff', '--unified=0', cleanRef], {
      cwd: absWs,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    });
    if (diffRes.status !== 0) {
      throw new ConfigError(`git diff failed for ref "${cleanRef}": ${(diffRes.stderr || '').trim()}`);
    }
    diffLineMap = parseAddedLinesFromDiff(diffRes.stdout || '');
    targetRelFiles = Array.from(diffLineMap.keys()).sort();
  } else {
    const lsRes = spawnSync('git', ['ls-files'], {
      cwd: absWs,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024
    });
    if (lsRes.status === 0 && lsRes.stdout) {
      targetRelFiles = lsRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .sort();
    } else {
      walkNonIgnoredFiles(absWs, absWs, targetRelFiles);
      targetRelFiles.sort();
    }
  }

  /** @type {CandidatePointer[]} */
  const pointers = [];
  let filesScanned = 0;
  let fixturePointers = 0;

  for (const relFile of targetRelFiles) {
    if (!matchesPathPrefixes(relFile, opts.pathPrefixes)) continue;
    const absFile = path.join(absWs, relFile);
    if (!fs.existsSync(absFile)) continue;
    const stat = fs.statSync(absFile);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;

    const buf = fs.readFileSync(absFile);
    // Skip binary files containing NUL bytes
    if (buf.includes(0)) continue;

    filesScanned += 1;
    const text = buf.toString('utf8');
    const onlyLines = diffLineMap ? diffLineMap.get(relFile) || null : null;
    const likelyFixture = isLikelyFixturePath(relFile);
    for (const p of scanFileContent(relFile, text, { categories: opts.categories, onlyLines })) {
      if (likelyFixture) fixturePointers += 1;
      if (opts.excludeFixtures && likelyFixture) continue;
      pointers.push({ ...p, likelyFixture });
    }
  }

  /** @type {Record<string, number>} */
  const byCategory = Object.assign(Object.create(null), {
    'secrets-privacy': 0,
    'ci-workflows': 0,
    'code-sinks': 0
  });
  for (const p of pointers) {
    const prev = Object.hasOwn(byCategory, p.category) ? byCategory[p.category] : 0;
    byCategory[p.category] = prev + 1;
  }

  return {
    schemaVersion: '1.0',
    mode: opts.diffRef ? `diff:${opts.diffRef.trim()}` : 'workspace',
    workspace: redactHomePath(absWs),
    note: 'All pointers are deterministic 0-token candidates. Every item MUST pass adversarial disproof (4-proof rule) before being reported as a Confirmed Finding.',
    filesScanned,
    pointersCount: pointers.length,
    fixturePointers,
    byCategory,
    pointers
  };
}

/**
 * Build a Proofstack `bugfix` spec JSON object from a confirmed security finding without touching disk.
 * @param {{
 *   id: string,
 *   title: string,
 *   profiles?: string[],
 *   lawFiles: string[],
 *   ownedFiles: string[],
 *   invariant: string,
 *   verifyCommands?: Array<{ name: string, cmd: string }>,
 *   maxDiffLines?: number
 * }} opts
 */
export function buildProofstackBugfixBlueprint(opts) {
  if (!opts.id || !/^[A-Za-z0-9_-]+$/.test(opts.id.trim())) {
    throw new ConfigError('--id must be a non-empty alphanumeric/hyphen ID (for example "SEC-01").');
  }
  if (!opts.title || !opts.title.trim()) {
    throw new ConfigError('--title is required to generate a Proofstack bugfix blueprint.');
  }
  if (!opts.invariant || !opts.invariant.trim()) {
    throw new ConfigError('--invariant is required to define the falsifiable security LAW-01.');
  }
  if (!Array.isArray(opts.lawFiles) || opts.lawFiles.length === 0) {
    throw new ConfigError('At least one --law-file is required.');
  }
  if (!Array.isArray(opts.ownedFiles) || opts.ownedFiles.length === 0) {
    throw new ConfigError('At least one --owned-file is required.');
  }

  const lawFiles = Array.from(new Set(opts.lawFiles.map((p) => normalizeSafeRelPath(p, '--law-file'))));
  const ownedFiles = Array.from(new Set(opts.ownedFiles.map((p) => normalizeSafeRelPath(p, '--owned-file'))));

  const lawSet = new Set(lawFiles);
  for (const owned of ownedFiles) {
    if (lawSet.has(owned)) {
      throw new ConfigError(`Disjoint boundary violation: "${owned}" cannot appear in both lawFiles and ownedFiles.`);
    }
  }

  const slug = `${opts.id.trim()}-${opts.title.trim()}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);

  const profiles = Array.from(new Set(['generic', ...(opts.profiles || []).filter(Boolean)]));
  const maxDiffLines = opts.maxDiffLines === undefined ? 120 : opts.maxDiffLines;
  if (!Number.isInteger(maxDiffLines) || maxDiffLines <= 0) {
    throw new ConfigError('--max-diff-lines must be a positive integer.');
  }

  const verifyCommands =
    opts.verifyCommands && opts.verifyCommands.length > 0
      ? opts.verifyCommands
      : [{ name: 'laws', cmd: `<run-failing-then-passing-regression-law:${lawFiles[0]}>` }];

  return {
    taskId: slug,
    playbook: 'bugfix',
    profiles,
    lawFiles,
    ownedFiles,
    allowlistPaths: [],
    extraAntiCheatRules: [],
    laws: [
      {
        id: 'LAW-01',
        statement: opts.invariant.trim()
      }
    ],
    verifyCommands,
    maxDiffLines
  };
}

/**
 * Parse CLI arguments supporting repeatable flags and boolean switches.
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
 * Render human-readable pre-scan output.
 * @param {ReturnType<typeof scanWorkspace>} result
 * @returns {string}
 */
function renderHumanScan(result) {
  const lines = [
    `[security-audit-scan] mode=${result.mode} filesScanned=${result.filesScanned} candidatePointers=${result.pointersCount}`,
    `  secrets-privacy=${result.byCategory['secrets-privacy']} | ci-workflows=${result.byCategory['ci-workflows']} | code-sinks=${result.byCategory['code-sinks']}`
  ];
  for (const p of result.pointers) {
    lines.push(`- [${p.severityHint}] ${p.ruleId} ${p.file}:${p.line} — ${p.title}${p.likelyFixture ? ' (likely fixture)' : ''}`);
    if (p.maskedExcerpt !== undefined) {
      lines.push(`    Excerpt: ${p.maskedExcerpt}`);
    }
    if (p.disproofQuestion !== undefined) {
      lines.push(`    Disproof check: ${p.disproofQuestion}`);
    }
  }
  if ('truncated' in result && result.truncated) {
    lines.push(`(${result.omittedPointers} lower-priority pointers omitted by --max-pointers)`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Render a human-readable scan summary (no excerpts).
 * @param {ReturnType<typeof summarizeScan>} summary
 * @returns {string}
 */
function renderHumanSummary(summary) {
  const sev = summary.bySeverity;
  const lines = [
    `[security-audit-scan] mode=${summary.mode} filesScanned=${summary.filesScanned} candidatePointers=${summary.pointersCount} likelyFixture=${summary.fixturePointers}`,
    `  Critical=${sev.Critical} | High=${sev.High} | Medium=${sev.Medium} | Low=${sev.Low}`
  ];
  for (const s of summary.slices) {
    lines.push(
      `- ${s.path}: ${s.pointers} pointers (C=${s.bySeverity.Critical} H=${s.bySeverity.High} M=${s.bySeverity.Medium} L=${s.bySeverity.Low}, likelyFixture=${s.fixturePointers})`
    );
  }
  lines.push('Detail per slice: scan --path <slice> --json');
  return lines.join('\n') + '\n';
}

/**
 * @param {ReturnType<typeof extractWorkspaceFacts>} facts
 * @returns {string}
 */
function renderHumanFacts(facts) {
  const lines = [
    `[security-audit-facts] mode=${facts.mode} filesAnalyzed=${facts.filesAnalyzed} fixturesSkipped=${facts.fixturesSkipped} estimatedTokens~=${facts.estimatedTokens} cache=(enabled=${facts.cache.enabled}, hits=${facts.cache.hits}, misses=${facts.cache.misses})`
  ];
  const uncheckedFs = facts.fsOps.filter((f) => f.hasUncheckedStatOrRead);
  lines.push(`- Filesystem ops: ${facts.fsOps.length} file(s) (${uncheckedFs.length} without lstat/symlink_metadata)`);
  for (const f of uncheckedFs.slice(0, 10)) {
    lines.push(`    * ${f.file}: ops=[${f.ops.join(', ')}]`);
  }
  lines.push(`- Parity groups: ${facts.parityMatrix.length}`);
  for (const g of facts.parityMatrix) {
    lines.push(`    * [${g.files.join(', ')}] shared=${g.sharedFieldsCount} divergences=${g.divergences.length}`);
    for (const d of g.divergences.slice(0, 10)) {
      lines.push(`        - ${d.field}: missing in [${d.missingIn.join(', ')}]`);
    }
  }
  lines.push(`- Unguarded dictionary lookups: ${facts.dictLookups.length} file(s)`);
  for (const d of facts.dictLookups.slice(0, 10)) {
    lines.push(`    * ${d.file}: ${d.unguarded.map((u) => `${u.expr}@L${u.line}`).join(', ')}`);
  }
  lines.push(`- External commands: ${facts.commandExecs.length} file(s) (${facts.commandExecs.filter((c) => c.hasShellExec).length} with shell execution)`);
  lines.push(`- Input entry sources: ${facts.inputEntries.length} file(s)`);
  return lines.join('\n') + '\n';
}

/**
 * Combined 1-step preflight combining facts extraction, scan summary, and capped compact non-fixture pointers (`0` LLM tokens).
 * @param {string} workspaceDir
 * @param {{
 *   diffRef?: string,
 *   pathPrefixes?: string[],
 *   includeFixtures?: boolean,
 *   parityGroups?: string[][],
 *   summaryDepth?: number,
 *   maxPointers?: number,
 *   cacheDir?: string
 * }} [opts]
 */
export function runPreflight(workspaceDir, opts = {}) {
  const facts = extractWorkspaceFacts(workspaceDir, {
    diffRef: opts.diffRef,
    pathPrefixes: opts.pathPrefixes,
    includeFixtures: opts.includeFixtures,
    parityGroups: opts.parityGroups,
    cacheDir: opts.cacheDir
  });
  const fullScan = scanWorkspace(workspaceDir, {
    diffRef: opts.diffRef,
    pathPrefixes: opts.pathPrefixes,
    excludeFixtures: false
  });
  const scanSummary = summarizeScan(fullScan, { depth: opts.summaryDepth });
  const nonFixtureScan = {
    ...fullScan,
    pointers: fullScan.pointers.filter((p) => !p.likelyFixture)
  };
  const maxPointers = opts.maxPointers ?? 25;
  const capped = capPointers(nonFixtureScan, maxPointers);
  const compact = compactPointers(capped);

  const payload = {
    schemaVersion: '1.0',
    mode: facts.mode,
    workspace: facts.workspace,
    estimatedTokens: 0,
    facts,
    scanSummary,
    nonFixturePointers: compact.pointers,
    truncatedPointers: Boolean('truncated' in capped && capped.truncated),
    omittedNonFixturePointers: 'omittedPointers' in capped ? capped.omittedPointers : 0
  };
  payload.estimatedTokens = Math.ceil(JSON.stringify(payload).length / 3.5);
  return payload;
}

/**
 * @param {ReturnType<typeof runPreflight>} preflight
 * @returns {string}
 */
function renderHumanPreflight(preflight) {
  const lines = [
    `[security-audit-preflight] mode=${preflight.mode} estimatedTokens~=${preflight.estimatedTokens} nonFixturePointers=${preflight.nonFixturePointers.length}`,
    renderHumanFacts(preflight.facts).trimEnd(),
    renderHumanSummary(preflight.scanSummary).trimEnd()
  ];
  return lines.join('\n') + '\n';
}

/**
 * @param {ReturnType<typeof buildEvidenceBundle>} bundle
 * @returns {string}
 */
function renderHumanBundle(bundle) {
  const lines = [`[security-audit-bundle] hypotheses=${bundle.hypotheses.length}`];
  for (const h of bundle.hypotheses) {
    lines.push(`- ${h.id} (sha256=${h.bundleSha256.slice(0, 12)}...)${h.claim ? `: ${h.claim}` : ''}`);
    for (const s of h.snippets) {
      lines.push(`  [${s.file}:${s.startLine}-${s.endLine}]`);
      for (const l of s.lines) {
        lines.push(`    ${l.line}: ${l.text}`);
      }
    }
  }
  return lines.join('\n') + '\n';
}

/**
 * @param {ReturnType<typeof validateVerdicts>} report
 * @returns {string}
 */
function renderHumanVerdicts(report) {
  const s = report.summary;
  const lines = [
    `[security-audit-verdicts] valid=${report.valid} total=${s.total} confirmed=${s.confirmed} external=${s.externalAssumptions} refuted=${s.refuted}`
  ];
  for (const err of report.errors) {
    lines.push(`  - ERROR: ${err}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * @param {string[] | undefined} rawList
 * @returns {string[]}
 */
function normalizePathPrefixes(rawList) {
  return (rawList || [])
    .flatMap((v) => v.split(','))
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const cleanDot = s.replace(/\\/g, '/').replace(/\/+$/, '');
      if (cleanDot === '.' || cleanDot === './') return '.';
      return normalizeSafeRelPath(cleanDot, '--path');
    });
}

/**
 * @param {string} absPath
 * @returns {any}
 */
function readJsonArgFile(absPath) {
  if (!fs.existsSync(absPath)) {
    throw new ConfigError(`JSON file not found: ${redactHomePath(absPath)}`);
  }
  try {
    return JSON.parse(fs.readFileSync(absPath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Invalid JSON in ${redactHomePath(absPath)}: ${msg}`);
  }
}

function printUsage() {
  process.stdout.write(
    [
      'Bibman Orchestrator — Zero-Dependency Security Audit Pre-Scanner, Facts Pipeline & Proofstack Bridge',
      '',
      'Usage:',
      '  audit-scan.mjs preflight [--workspace <dir>] [--diff <git-ref>] [--path <dir-or-file>...] [--parity-group <a,b,c>...]',
      '                           [--include-fixtures] [--summary-depth <N>] [--max-pointers <N>] [--cache-dir <dir>] [--json]',
      '  audit-scan.mjs scan [--workspace <dir>] [--diff <git-ref>] [--categories secrets-privacy,ci-workflows,code-sinks] [--json]',
      '                      [--path <dir-or-file>...] [--summary [--summary-depth <N>]] [--exclude-fixtures] [--compact] [--max-pointers <N>]',
      '  audit-scan.mjs facts [--workspace <dir>] [--diff <git-ref>] [--path <dir-or-file>...] [--parity-group <a,b,c>...]',
      '                       [--include-fixtures] [--cache-dir <dir>] [--json]',
      '  audit-scan.mjs bundle (--request <file.json> | --range <file:start[-end]>...) [--id <HYP-ID>] [--claim <text>] [--workspace <dir>] [--context <N>] [--cache-dir <dir>] [--json]',
      '  audit-scan.mjs validate-verdicts --verdicts <file.json> [--bundle <bundle.json>] [--cache-dir <dir>] [--workspace <dir>] [--json]',
      '  audit-scan.mjs blueprint --id <SEC-ID> --title <text> --law-file <path>... --owned-file <path>... --invariant <text>',
      '                           [--profile <name>...] [--verify-cmd <name=cmd>...] [--max-diff-lines <N>] [--json]',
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

    if (subcommand === 'scan') {
      const { flags, lists } = parseArgs(
        rest,
        new Set(['json', 'summary', 'exclude-fixtures', 'compact']),
        new Set(['path'])
      );
      for (const k of Object.keys(flags)) {
        if (!['workspace', 'diff', 'categories', 'json', 'summary', 'summary-depth', 'max-pointers', 'exclude-fixtures', 'compact'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for scan.`);
        }
      }

      /** @param {string} name */
      const positiveIntFlag = (name) => {
        if (!Object.hasOwn(flags, name) || flags[name] === undefined) return undefined;
        const n = Number(flags[name]);
        if (!Number.isInteger(n) || n < 1) {
          throw new ConfigError(`--${name} must be a positive integer.`);
        }
        return n;
      };
      const summaryDepth = positiveIntFlag('summary-depth');
      const maxPointers = positiveIntFlag('max-pointers');
      if (summaryDepth !== undefined && flags.summary !== 'true') {
        throw new ConfigError('--summary-depth requires --summary.');
      }
      if (maxPointers !== undefined && flags.summary === 'true') {
        throw new ConfigError('--max-pointers cannot be combined with --summary (a summary has no pointer list).');
      }
      if (flags.compact === 'true' && flags.summary === 'true') {
        throw new ConfigError('--compact cannot be combined with --summary.');
      }
      const pathPrefixes = normalizePathPrefixes(lists.path);

      /** @type {Set<string> | undefined} */
      let categories;
      if (flags.categories) {
        const parts = flags.categories.split(',').map((s) => s.trim()).filter(Boolean);
        if (parts.length === 0 || parts.some((c) => !VALID_CATEGORY_SET.has(c))) {
          throw new ConfigError(
            `Invalid --categories "${flags.categories}". Expected comma-separated subset of: ${VALID_CATEGORIES.join(', ')}`
          );
        }
        categories = new Set(parts);
      }

      const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
      const result = scanWorkspace(workspaceDir, {
        diffRef: flags.diff,
        categories,
        pathPrefixes,
        excludeFixtures: flags['exclude-fixtures'] === 'true'
      });

      if (flags.summary === 'true') {
        const summary = summarizeScan(result, { depth: summaryDepth });
        process.stdout.write(
          flags.json === 'true' ? JSON.stringify(summary, null, 2) + '\n' : renderHumanSummary(summary)
        );
        return 0;
      }

      const capped = maxPointers !== undefined ? capPointers(result, maxPointers) : result;
      const output = flags.compact === 'true' ? compactPointers(capped) : capped;
      if (flags.json === 'true') {
        process.stdout.write(JSON.stringify(output, null, 2) + '\n');
      } else {
        process.stdout.write(renderHumanScan(output));
      }
      return 0;
    }

    if (subcommand === 'blueprint') {
      const { flags, lists } = parseArgs(
        rest,
        new Set(['json']),
        new Set(['law-file', 'owned-file', 'profile', 'verify-cmd'])
      );
      for (const k of Object.keys(flags)) {
        if (!['id', 'title', 'invariant', 'max-diff-lines', 'json'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for blueprint.`);
        }
      }

      /** @type {Array<{ name: string, cmd: string }>} */
      const verifyCommands = [];
      for (const rawCmd of lists['verify-cmd'] || []) {
        const eq = rawCmd.indexOf('=');
        if (eq <= 0 || eq === rawCmd.length - 1) {
          throw new ConfigError(`--verify-cmd "${rawCmd}" must use format "<name>=<command>".`);
        }
        verifyCommands.push({
          name: rawCmd.slice(0, eq).trim(),
          cmd: rawCmd.slice(eq + 1).trim()
        });
      }

      const maxDiffLines =
        flags['max-diff-lines'] !== undefined ? Number(flags['max-diff-lines']) : undefined;

      const spec = buildProofstackBugfixBlueprint({
        id: flags.id || '',
        title: flags.title || '',
        invariant: flags.invariant || '',
        profiles: lists.profile || [],
        lawFiles: lists['law-file'] || [],
        ownedFiles: lists['owned-file'] || [],
        verifyCommands,
        maxDiffLines
      });

      process.stdout.write(JSON.stringify(spec, null, 2) + '\n');
      return 0;
    }

    if (subcommand === 'facts') {
      const { flags, lists } = parseArgs(
        rest,
        new Set(['json', 'include-fixtures']),
        new Set(['path', 'parity-group'])
      );
      for (const k of Object.keys(flags)) {
        if (!['workspace', 'diff', 'json', 'include-fixtures', 'cache-dir'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for facts.`);
        }
      }
      const pathPrefixes = normalizePathPrefixes(lists.path);
      const parityGroups = (lists['parity-group'] || []).map((rawGrp) => {
        const files = rawGrp
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => normalizeSafeRelPath(s, '--parity-group'));
        if (files.length < 2) {
          throw new ConfigError('--parity-group requires at least two comma-separated workspace file paths.');
        }
        return files;
      });
      const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
      const cacheDir = flags['cache-dir'] ? path.resolve(flags['cache-dir']) : undefined;
      const facts = extractWorkspaceFacts(workspaceDir, {
        diffRef: flags.diff,
        pathPrefixes,
        includeFixtures: flags['include-fixtures'] === 'true',
        parityGroups,
        cacheDir
      });
      process.stdout.write(
        flags.json === 'true' ? JSON.stringify(facts, null, 2) + '\n' : renderHumanFacts(facts)
      );
      return 0;
    }

    if (subcommand === 'preflight') {
      const { flags, lists } = parseArgs(
        rest,
        new Set(['json', 'include-fixtures']),
        new Set(['path', 'parity-group'])
      );
      for (const k of Object.keys(flags)) {
        if (!['workspace', 'diff', 'json', 'include-fixtures', 'summary-depth', 'max-pointers', 'cache-dir'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for preflight.`);
        }
      }
      /** @param {string} name */
      const positiveInt = (name) => {
        if (!Object.hasOwn(flags, name) || flags[name] === undefined) return undefined;
        const n = Number(flags[name]);
        if (!Number.isInteger(n) || n < 1) {
          throw new ConfigError(`--${name} must be a positive integer.`);
        }
        return n;
      };
      const summaryDepth = positiveInt('summary-depth');
      const maxPointers = positiveInt('max-pointers');
      const pathPrefixes = normalizePathPrefixes(lists.path);
      const parityGroups = (lists['parity-group'] || []).map((rawGrp) => {
        const files = rawGrp
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .map((s) => normalizeSafeRelPath(s, '--parity-group'));
        if (files.length < 2) {
          throw new ConfigError('--parity-group requires at least two comma-separated workspace file paths.');
        }
        return files;
      });
      const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
      const cacheDir = flags['cache-dir'] ? path.resolve(flags['cache-dir']) : undefined;
      const preflight = runPreflight(workspaceDir, {
        diffRef: flags.diff,
        pathPrefixes,
        includeFixtures: flags['include-fixtures'] === 'true',
        parityGroups,
        summaryDepth,
        maxPointers,
        cacheDir
      });
      process.stdout.write(
        flags.json === 'true' ? JSON.stringify(preflight, null, 2) + '\n' : renderHumanPreflight(preflight)
      );
      return 0;
    }

    if (subcommand === 'bundle') {
      const { flags, lists } = parseArgs(rest, new Set(['json']), new Set(['range']));
      for (const k of Object.keys(flags)) {
        if (!['workspace', 'request', 'id', 'claim', 'context', 'cache-dir', 'json'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for bundle.`);
        }
      }
      const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
      const cacheDir = flags['cache-dir'] ? path.resolve(flags['cache-dir']) : undefined;
      let contextLines = 0;
      if (flags.context !== undefined) {
        contextLines = Number(flags.context);
        if (!Number.isInteger(contextLines) || contextLines < 0) {
          throw new ConfigError('--context must be a non-negative integer.');
        }
      }

      /** @type {any} */
      let request;
      if (flags.request) {
        if ((lists.range || []).length > 0) {
          throw new ConfigError('Pass either --request or --range, not both.');
        }
        request = readJsonArgFile(path.resolve(flags.request));
      } else {
        const rawRanges = lists.range || [];
        if (rawRanges.length === 0) {
          throw new ConfigError('bundle requires --request <file.json> or one or more --range <file:start[-end]>.');
        }
        const parsedRanges = rawRanges.map((rawSpec) => {
          const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(rawSpec.trim());
          if (!m) {
            throw new ConfigError(`Invalid --range "${rawSpec}". Expected format <file:start[-end]>.`);
          }
          const startLine = Number(m[2]);
          const endLine = m[3] ? Number(m[3]) : startLine;
          return { file: m[1], startLine, endLine };
        });
        request = {
          hypotheses: [
            {
              id: flags.id || 'HYP-01',
              claim: flags.claim || '',
              ranges: parsedRanges
            }
          ]
        };
      }

      const bundle = buildEvidenceBundle(workspaceDir, request, { contextLines, cacheDir });
      process.stdout.write(
        flags.json === 'true' ? JSON.stringify(bundle, null, 2) + '\n' : renderHumanBundle(bundle)
      );
      return 0;
    }

    if (subcommand === 'validate-verdicts') {
      const { flags } = parseArgs(rest, new Set(['json']));
      for (const k of Object.keys(flags)) {
        if (!['workspace', 'verdicts', 'bundle', 'cache-dir', 'json'].includes(k)) {
          throw new ConfigError(`Unknown flag --${k} for validate-verdicts.`);
        }
      }
      if (!flags.verdicts) {
        throw new ConfigError('validate-verdicts requires --verdicts <file.json>.');
      }
      const workspaceDir = flags.workspace ? path.resolve(flags.workspace) : process.cwd();
      const cacheDir = flags['cache-dir'] ? path.resolve(flags['cache-dir']) : undefined;
      const verdictsData = readJsonArgFile(path.resolve(flags.verdicts));
      const bundleData = flags.bundle ? readJsonArgFile(path.resolve(flags.bundle)) : undefined;
      const report = validateVerdicts(workspaceDir, verdictsData, { cacheDir, bundle: bundleData });
      process.stdout.write(
        flags.json === 'true' ? JSON.stringify(report, null, 2) + '\n' : renderHumanVerdicts(report)
      );
      return report.valid ? 0 : 1;
    }

    throw new ConfigError(
      `Unknown subcommand "${subcommand}". Expected: preflight, scan, facts, bundle, validate-verdicts, blueprint.`
    );
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[security-audit-scan] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[security-audit-scan] INTERNAL_ERROR: ${msg}\n`);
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
