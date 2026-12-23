import { it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Relative link targets of a Markdown text, without fenced blocks, inline code, anchors or URLs.
 * @param {string} text
 * @returns {string[]}
 */
function relativeLinks(text) {
  const prose = text.replace(/^ *(```|~~~)[\s\S]*?^ *\1/gm, '').replace(/`[^`\n]*`/g, 'code');
  return [...prose.matchAll(/\]\(<?([^)\s>]+)>?(?: "[^"]*")?\)/g)]
    .map((m) => m[1].split('#')[0])
    .filter((target) => target !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

it('relative links in tracked Markdown files lead to an existing file', () => {
  const ls = spawnSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ls.status, 0, ls.stderr);
  const files = ls.stdout.split('\0').filter(Boolean);
  let checked = 0;
  /** @type {string[]} */
  const broken = [];
  for (const file of files) {
    for (const target of relativeLinks(fs.readFileSync(path.join(ROOT, file), 'utf8'))) {
      checked++;
      if (!fs.existsSync(path.resolve(ROOT, path.dirname(file), decodeURIComponent(target)))) broken.push(`${file} -> ${target}`);
    }
  }
  assert.ok(checked > 0, 'no links were found');
  assert.deepEqual(broken, []);
});
