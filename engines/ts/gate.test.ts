import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import * as tsGate from './gate.ts';
import * as nodeGate from '../../src/skills/proofstack/scripts/gate.mjs';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('TypeScript Gate Engine — Unit & Cross-Engine Parity', () => {
  it('the Node, TypeScript and Rust engines declare the same version', () => {
    const root = path.resolve(import.meta.dirname, '..', '..');
    const read = (rel: string, re: RegExp) => re.exec(fs.readFileSync(path.join(root, rel), 'utf8'))?.[1];
    const node = read('src/skills/proofstack/scripts/gate.mjs', /^const ENGINE_VERSION = '([^']+)';/m);
    assert.match(node ?? '', /^\d+\.\d+\.\d+$/);
    assert.equal(read('engines/ts/gate.ts', /^const ENGINE_VERSION = '([^']+)';/m), node);
    assert.equal(read('engines/rust/Cargo.toml', /^version = "([^"]+)"/m), node);
    assert.equal(read('engines/rust/Cargo.lock', /^name = "proofstack-gate"\r?\nversion = "([^"]+)"/m), node);
  });

  it('normalizeRelPath matches Node engine behavior and rejects unsafe paths', () => {
    const valid = ['.\\src\\a\\b.ts', './src//foo/./bar.ts', 'README.md'];
    for (const sample of valid) {
      assert.equal(tsGate.normalizeRelPath(sample), nodeGate.normalizeRelPath(sample));
    }
    for (const bad of ['../escape.ts', '/abs/path.ts', 'C:\\Windows\\file.txt', '']) {
      assert.throws(() => tsGate.normalizeRelPath(bad));
      assert.throws(() => nodeGate.normalizeRelPath(bad));
    }
  });

  it('validateDisjointPaths returns identical overlaps', () => {
    const laws = ['laws/a.ts', 'src\\shared.ts'];
    const owned = ['src/shared.ts', 'src/impl.ts'];
    assert.deepEqual(
      tsGate.validateDisjointPaths(laws, owned),
      nodeGate.validateDisjointPaths(laws, owned)
    );
  });

  it('getAntiCheatRules exposes identical rule IDs across all 7 profiles', () => {
    const profiles = ['generic', 'typescript', 'javascript', 'python', 'rust', 'go', 'java'];
    const tsIds = tsGate.getAntiCheatRules(profiles).map((r) => r.id);
    const nodeIds = nodeGate.getAntiCheatRules(profiles).map((r) => r.id);
    assert.deepEqual(tsIds, nodeIds);
  });

  it('parseGitStatusPorcelain matches Node engine output including renames and .proofstack filtering', () => {
    const porcelain = [
      ' M src/a.ts',
      '?? .proofstack/task.laws.json',
      '?? "src/with spaces.ts"',
      'R  src/old.ts -> src/new.ts'
    ].join('\n');
    assert.deepEqual(
      tsGate.parseGitStatusPorcelain(porcelain),
      nodeGate.parseGitStatusPorcelain(porcelain)
    );
  });

  it('extractAddedLinesFromUnifiedDiff and scanLinesForAntiCheat match Node engine', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      'index 111..222 100644',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,3 @@',
      '-const oldVal = 1;',
      '+const newVal = 2;',
      '+export const x = (1 as any);'
    ].join('\n');

    const tsParsed = tsGate.extractAddedLinesFromUnifiedDiff(diff);
    const nodeParsed = nodeGate.extractAddedLinesFromUnifiedDiff(diff);
    assert.deepEqual(tsParsed, nodeParsed);

    const tsFindings = tsGate.scanLinesForAntiCheat(
      'src/a.ts',
      tsParsed.addedLines,
      tsGate.getAntiCheatRules(['generic', 'typescript'])
    );
    const nodeFindings = nodeGate.scanLinesForAntiCheat(
      'src/a.ts',
      nodeParsed.addedLines,
      nodeGate.getAntiCheatRules(['generic', 'typescript'])
    );
    assert.deepEqual(tsFindings, nodeFindings);
  });

  it('computeWorkspaceFingerprint produces byte-identical SHA-256 across engines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofstack-ts-parity-'));
    tempDirs.push(dir);
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/b.ts'), 'export const b = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src/a.ts'), 'export const a = 1;\n', 'utf8');

    const manifestHash = tsGate.sha256Buffer('manifest-content');
    const changed = ['src/b.ts', 'src/a.ts', 'src/deleted.ts'];

    assert.equal(
      tsGate.computeWorkspaceFingerprint(dir, manifestHash, changed),
      nodeGate.computeWorkspaceFingerprint(dir, manifestHash, changed)
    );
    assert.equal(
      tsGate.computeWorkspaceFingerprint(dir, manifestHash, changed, 'abc1234'),
      nodeGate.computeWorkspaceFingerprint(dir, manifestHash, changed, 'abc1234')
    );
    assert.notEqual(
      tsGate.computeWorkspaceFingerprint(dir, manifestHash, changed, 'abc1234'),
      tsGate.computeWorkspaceFingerprint(dir, manifestHash, changed, 'def5678')
    );

    // Dangling symlinks must hash their symlink target cleanly instead of collapsing to "DELETED"
    const danglePath = path.join(dir, 'src/dangle.ts');
    let canCreateSymlinks = false;
    try {
      fs.symlinkSync('../target-one', danglePath, 'file');
      canCreateSymlinks = true;
    } catch {
      canCreateSymlinks = false;
    }
    if (canCreateSymlinks) {
      const fpDangle1Ts = tsGate.computeWorkspaceFingerprint(dir, manifestHash, ['src/dangle.ts']);
      const fpDangle1Node = nodeGate.computeWorkspaceFingerprint(dir, manifestHash, ['src/dangle.ts']);
      assert.equal(fpDangle1Ts, fpDangle1Node);

      fs.rmSync(danglePath);
      const fpDeletedTs = tsGate.computeWorkspaceFingerprint(dir, manifestHash, ['src/dangle.ts']);
      assert.notEqual(fpDangle1Ts, fpDeletedTs);

      fs.symlinkSync('../target-two', danglePath, 'file');
      const fpDangle2Ts = tsGate.computeWorkspaceFingerprint(dir, manifestHash, ['src/dangle.ts']);
      const fpDangle2Node = nodeGate.computeWorkspaceFingerprint(dir, manifestHash, ['src/dangle.ts']);
      assert.equal(fpDangle2Ts, fpDangle2Node);
      assert.notEqual(fpDangle1Ts, fpDangle2Ts);
    }
  });

  it('SEC-02: detectLangSyntax, parseScanMode, projectFileLines, and target scanning match Node engine', () => {
    for (const p of ['src/a.ts', 'App.tsx', 'mod.mts', 'lib.rs', 'main.go', 'app.py', 'stubs/a.pyi', 'README.md']) {
      assert.equal(tsGate.detectLangSyntax(p), nodeGate.detectLangSyntax(p));
    }
    assert.equal(tsGate.parseScanMode('code-aware'), 'code-aware');
    assert.equal(tsGate.parseScanMode('line'), 'line');
    assert.throws(() => tsGate.parseScanMode('invalid'));

    const samples: Array<[tsGate.LangSyntax, string]> = [
      [
        'c-style',
        [
          'const s = "as any @ts-ignore";',
          'const t = `a ${x as any} b`;',
          'dangerousCall(x); // trailing comment'
        ].join('\n')
      ],
      ['rust', 'fn f<\'a>(s: &\'a str) { let r = r#"unsafe { }"#; /* /* nested */ */ unsafe { 1 } }\n'],
      ['go', 'const s = `// nolint\nt.Skip()`\n_ = 1 // nolint\n'],
      ['python', '"""\nraise NotImplementedError\n"""\ndef f(): # noqa\n    pass\n'],
      ['plain', 'plain text\n']
    ];
    for (const [lang, code] of samples) {
      assert.deepEqual(tsGate.projectFileLines(code, lang), nodeGate.projectFileLines(code, lang));
    }

    const eolRule = [{ id: 'code-eol', pattern: 'dangerousCall\\([^)]*\\);\\s*$', target: 'code' as const }];
    const tsRules = tsGate.getAntiCheatRules(['generic', 'typescript'], eolRule);
    const nodeRules = nodeGate.getAntiCheatRules(['generic', 'typescript'], eolRule);
    assert.deepEqual(
      tsRules.map((r) => ({ id: r.id, target: r.target })),
      nodeRules.map((r) => ({ id: r.id, target: r.target }))
    );

    const projections = tsGate.projectFileLines(samples[0][1], 'c-style');
    assert.deepEqual(
      tsGate.scanProjectedLinesForAntiCheat('src/app.ts', [1, 2, 3], projections, tsRules),
      nodeGate.scanProjectedLinesForAntiCheat('src/app.ts', [1, 2, 3], projections, nodeRules)
    );
  });
});
