import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as repoMap from '../src/skills/orchestrator/scripts/repo-map.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(__dirname, '..', 'src', 'skills', 'orchestrator', 'scripts', 'repo-map.mjs');

/** @type {string[]} */
const temps = [];
afterEach(() => {
  while (temps.length) fs.rmSync(/** @type {string} */ (temps.pop()), { recursive: true, force: true });
});
/** @param {Record<string, string>} files */
const project = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-repomap-'));
  temps.push(root);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  return root;
};

describe('repo-map.mjs (ADR 005, E4)', () => {
  it('finds exported symbols per language, in order and without duplicates', () => {
    assert.deepEqual(
      repoMap.symbolsOf('a.ts', 'export function add() {}\nfunction hidden() {}\nexport const PI = 3;\nexport { add as plus, other }\nexport default class Box {}\n'),
      ['add', 'PI', 'plus', 'other', 'Box']
    );
    assert.deepEqual(repoMap.symbolsOf('m.py', 'def run():\n    def inner(): pass\nclass Job:\n    pass\n'), ['run', 'Job']);
    assert.deepEqual(repoMap.symbolsOf('x.go', 'func New() {}\nfunc private() {}\nfunc (s *S) Do() {}\ntype Config struct{}\n'), ['New', 'Do', 'Config']);
    assert.deepEqual(repoMap.symbolsOf('l.rs', 'pub fn parse() {}\nfn hidden() {}\npub struct Doc;\n'), ['parse', 'Doc']);
    assert.deepEqual(repoMap.symbolsOf('A.java', 'public final class Account {\n  public static void x() {}\n}\n'), ['Account']);
    assert.deepEqual(repoMap.symbolsOf('README.md', 'export function nope() {}'), []);
    assert.deepEqual(repoMap.symbolsOf('mod.rb', 'module Outer\n  class Inner\n  end\nend\n'), ['Outer', 'Inner'], 'indented symbols');
  });

  it('scans a file of blank lines in linear time', () => {
    const blank = '\n'.repeat(400000);
    for (const file of ['a.rs', 'a.java', 'a.rb', 'a.php']) {
      const started = performance.now();
      assert.deepEqual(repoMap.symbolsOf(file, blank), []);
      // The quadratic pattern needed over a minute for this size.
      assert.ok(performance.now() - started < 5000, file);
    }
  });

  it('groups files by folder with their symbols, and stays within the size budget', () => {
    const root = project({
      'src/math.mjs': 'export function add(a, b) { return a + b; }\n',
      'src/format.mjs': 'export function formatNumber(n) { return n.toFixed(2); }\n',
      'README.md': '# x\n',
      'node_modules/dep/index.js': 'export function dep() {}\n'
    });
    const map = repoMap.buildRepoMap(root);
    assert.match(map.text, /^# Repo map \(3 files\)/);
    assert.match(map.text, /## src\/\n- format\.mjs: formatNumber\n- math\.mjs: add\n/);
    assert.match(map.text, /## \.\/\n- README\.md\n/);
    assert.doesNotMatch(map.text, /node_modules|dep/);

    const many = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`lib/file${String(i).padStart(3, '0')}.js`, `export const value${i} = ${i};\n`]));
    const big = repoMap.buildRepoMap(project(many), { maxBytes: 1000 });
    assert.ok(big.bytes <= 1000 + 120, `${big.bytes}`);
    assert.ok(big.listed < 200);
    assert.match(big.text, /more files not shown \(size budget 1000 bytes\)/);
  });

  it('writes the map with --out and prints one summary line; rejects bad arguments', () => {
    const root = project({ 'src/a.js': 'export function a() {}\n' });
    const res = spawnSync(process.execPath, [SCRIPT, '--root', root, '--out', '.bibman/repo-map.md'], { encoding: 'utf8' });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^repo-map: 1 of 1 files, \d+ bytes -> \.bibman\/repo-map\.md\n$/);
    assert.match(fs.readFileSync(path.join(root, '.bibman', 'repo-map.md'), 'utf8'), /- a\.js: a/);
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--max-bytes', '10'], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync(process.execPath, [SCRIPT, '--bogus'], { encoding: 'utf8' }).status, 2);
  });
});
