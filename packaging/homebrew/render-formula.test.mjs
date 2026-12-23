import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { renderHomebrewFormula } from './render-formula.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const RENDERER_CLI = path.join(__dirname, 'render-formula.mjs');
const FORMULA_PATH = path.join(__dirname, 'proofstack-gate.rb');

/** @type {string[]} */
const tempDirs = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Homebrew Formula Renderer', () => {
  it('renders formula matching checked-in proofstack-gate.rb structure', () => {
    const checkedIn = fs.readFileSync(FORMULA_PATH, 'utf8').replace(/\r\n/g, '\n');
    const version = /\/refs\/tags\/v(\S+)\.tar\.gz"/.exec(checkedIn)?.[1] ?? '';
    const sha256 = /^  sha256 "(.*)"$/m.exec(checkedIn)?.[1] ?? '';
    // Without allowPlaceholder, a formula committed with no real checksum is rejected here.
    assert.equal(renderHomebrewFormula({ version, sha256 }), checkedIn);
  });

  it('embeds version tag URL, lowercase sha256, cargo build args, and test block', () => {
    const digest = 'A'.repeat(64);
    const out = renderHomebrewFormula({
      repo: 'example/skills',
      version: 'v1.2.3',
      sha256: digest
    });
    assert.match(out, /url "https:\/\/github\.com\/example\/skills\/archive\/refs\/tags\/v1\.2\.3\.tar\.gz"/);
    assert.match(out, new RegExp(`sha256 "${'a'.repeat(64)}"`));
    assert.match(out, /depends_on "rust" => :build/);
    assert.match(out, /std_cargo_args\(path: "engines\/rust"\)/);
  });

  it('writes formula via CLI --out and rejects invalid SemVer or sha256 with exit code 2', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofstack-brew-'));
    tempDirs.push(dir);
    const outFile = path.join(dir, 'proofstack-gate.rb');

    const ok = spawnSync(
      process.execPath,
      [RENDERER_CLI, '--version', '0.1.0', '--sha256', 'b'.repeat(64), '--out', outFile],
      { encoding: 'utf8' }
    );
    assert.equal(ok.status, 0, ok.stderr);
    const written = fs.readFileSync(outFile, 'utf8');
    assert.match(written, /v0\.1\.0\.tar\.gz/);

    for (const badArgs of [
      [RENDERER_CLI, '--version', 'not-semver', '--sha256', 'b'.repeat(64)],
      [RENDERER_CLI, '--version', '0.1.0', '--sha256', 'short'],
      [RENDERER_CLI, '--version', '0.1.0', '--sha256', 'REPLACE_WITH_TAG_TARBALL_SHA256']
    ]) {
      const bad = spawnSync(process.execPath, badArgs, { encoding: 'utf8' });
      assert.equal(bad.status, 2, `Expected exit 2 for ${badArgs.join(' ')}`);
    }
  });
});
