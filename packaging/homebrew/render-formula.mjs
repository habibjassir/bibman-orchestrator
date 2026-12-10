#!/usr/bin/env node
// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_REPO = 'habibjassir/bibman-orchestrator';
const PLACEHOLDER_SHA256 = 'REPLACE_WITH_TAG_TARBALL_SHA256';
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA256_RE = /^[a-fA-F0-9]{64}$/;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Render a deterministic Homebrew Ruby formula for `proofstack-gate`.
 * @param {{ repo?: string, version: string, sha256: string, allowPlaceholder?: boolean }} opts
 * @returns {string}
 */
export function renderHomebrewFormula(opts) {
  const repo = (opts.repo || DEFAULT_REPO).trim();
  if (!REPO_RE.test(repo)) {
    throw new ConfigError(`Invalid GitHub repository slug "${repo}". Expected "owner/repo".`);
  }
  const version = (opts.version || '').trim().replace(/^v/, '');
  if (!SEMVER_RE.test(version)) {
    throw new ConfigError(`Invalid SemVer version "${opts.version}". Expected X.Y.Z.`);
  }
  const rawSha = (opts.sha256 || '').trim();
  let sha256;
  if (opts.allowPlaceholder && rawSha === PLACEHOLDER_SHA256) {
    sha256 = PLACEHOLDER_SHA256;
  } else if (SHA256_RE.test(rawSha)) {
    sha256 = rawSha.toLowerCase();
  } else {
    throw new ConfigError(`Invalid sha256 "${opts.sha256}". Expected 64 hexadecimal characters.`);
  }

  return [
    'class ProofstackGate < Formula',
    '  desc "Zero-dependency deterministic verification gate engine for Proofstack Protocol v1"',
    `  homepage "https://github.com/${repo}"`,
    `  url "https://github.com/${repo}/archive/refs/tags/v${version}.tar.gz"`,
    `  sha256 "${sha256}"`,
    '  license "MIT"',
    '',
    '  depends_on "rust" => :build',
    '',
    '  def install',
    '    system "cargo", "install", *std_cargo_args(path: "engines/rust")',
    '  end',
    '',
    '  test do',
    '    output = shell_output("#{bin}/proofstack-gate profiles --json")',
    '    assert_match \'"schemaVersion": "1.0"\', output',
    '  end',
    'end',
    ''
  ].join('\n');
}

/**
 * @param {string[]} args
 * @param {Set<string>} booleanFlags
 * @returns {Record<string, string>}
 */
function parseArgs(args, booleanFlags) {
  /** @type {Record<string, string>} */
  const flags = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith('--')) {
      throw new ConfigError(`Unexpected positional argument "${token}".`);
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx !== -1) {
      flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      continue;
    }
    const key = token.slice(2);
    if (booleanFlags.has(key)) {
      flags[key] = 'true';
      continue;
    }
    const next = args[i + 1];
    if (next === undefined || next.startsWith('--')) {
      throw new ConfigError(`Missing value for flag --${key}`);
    }
    flags[key] = next;
    i++;
  }
  return flags;
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
export function main(argv) {
  try {
    if (argv.includes('--help') || argv.includes('-h')) {
      process.stdout.write(
        [
          'Render Proofstack Homebrew Formula',
          '',
          'Usage:',
          '  render-formula.mjs --version <X.Y.Z> (--sha256 <64-hex> | --placeholder) [--repo <owner/repo>] [--out <path>]',
          ''
        ].join('\n')
      );
      return 0;
    }

    const flags = parseArgs(argv, new Set(['placeholder']));
    const allowPlaceholder = flags.placeholder === 'true';
    const sha256 = flags.sha256 || (allowPlaceholder ? PLACEHOLDER_SHA256 : '');
    if (!flags.version) {
      throw new ConfigError('render-formula requires --version <X.Y.Z>.');
    }
    if (!sha256) {
      throw new ConfigError('render-formula requires --sha256 <64-hex> or --placeholder.');
    }

    const rendered = renderHomebrewFormula({
      repo: flags.repo,
      version: flags.version,
      sha256,
      allowPlaceholder
    });

    if (flags.out) {
      const outAbs = path.resolve(flags.out);
      fs.mkdirSync(path.dirname(outAbs), { recursive: true });
      fs.writeFileSync(outAbs, rendered, 'utf8');
    } else {
      process.stdout.write(rendered);
    }
    return 0;
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`[homebrew-formula] CONFIG_ERROR: ${err.message}\n`);
      return 2;
    }
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    process.stderr.write(`[homebrew-formula] INTERNAL_ERROR: ${msg}\n`);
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
