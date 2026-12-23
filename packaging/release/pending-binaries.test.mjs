import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { classifyBuildJobs, run } from './pending-binaries.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const steps = [{ name: 'Set up job' }, { name: 'Run Rust unit tests' }];
const build = (/** @type {string} */ target, /** @type {string | null} */ conclusion, /** @type {unknown[]} */ s = steps) => ({
  name: `Build, Sign & Attest (${target})`,
  conclusion,
  steps: s
});
const others = [
  { name: 'Package Harness Bundles', conclusion: 'success', steps },
  { name: 'Publish Tag Release', conclusion: null, steps }
];

describe('pending-binaries.mjs — when a release can go out without a gate binary', () => {
  it('publishes with the target pending when GitHub never assigned a runner (v0.3.1, first attempt)', () => {
    const jobs = [build('macos-arm64', 'cancelled', []), build('linux-x86_64', 'success'), build('windows-x86_64', 'success'), ...others];
    assert.deepEqual(run(JSON.stringify({ total_count: 5, jobs })), { code: 0, stdout: 'macos-arm64\n', stderr: '' });
  });

  it('publishes with nothing pending when every build succeeded', () => {
    assert.deepEqual(run(JSON.stringify([build('linux-x86_64', 'success'), ...others])), { code: 0, stdout: '', stderr: '' });
  });

  it('does not publish when a build started and did not succeed', () => {
    for (const bad of [build('macos-arm64', 'failure'), build('macos-arm64', 'cancelled'), build('macos-arm64', 'timed_out'), build('macos-arm64', null), build('macos-arm64', 'failure', [])]) {
      const res = run(JSON.stringify([build('linux-x86_64', 'success'), bad]));
      assert.equal(res.code, 1, JSON.stringify(bad));
      assert.match(res.stderr, /gate builds failed: macos-arm64/);
    }
    // One pending target does not hide another that failed.
    assert.equal(run(JSON.stringify([build('macos-arm64', 'cancelled', []), build('linux-x86_64', 'failure')])).code, 1);
  });

  it('fails closed on a list it does not understand', () => {
    assert.equal(run('{nope').code, 1);
    assert.equal(run('{}').code, 1);
    assert.equal(run(JSON.stringify(others)).code, 1);
    assert.deepEqual(classifyBuildJobs([{ name: 'Build, Sign & Attest (x)', conclusion: 'cancelled' }]).failed, ['x (cancelled)']);
  });

  it('reads stdin as a command', () => {
    const res = spawnSync(process.execPath, [path.join(HERE, 'pending-binaries.mjs')], {
      input: JSON.stringify({ jobs: [build('macos-arm64', 'cancelled', [])] }),
      encoding: 'utf8'
    });
    assert.deepEqual([res.status, res.stdout], [0, 'macos-arm64\n']);
  });

  it('the release workflow runs it, publishes only with the bundles, and removes the note once the binary arrives', () => {
    const wf = fs.readFileSync(path.resolve(HERE, '..', '..', '.github', 'workflows', 'rust-release.yml'), 'utf8').replace(/\r\n/g, '\n');
    const publish = wf.slice(wf.indexOf('  publish-release:'));
    assert.match(publish, /needs: \[build, package-plugin\]/);
    assert.match(publish, /!cancelled\(\) && needs\.package-plugin\.result == 'success' && startsWith\(github\.ref, 'refs\/tags\/v'\)/);
    assert.match(publish, /node packaging\/release\/pending-binaries\.mjs/);
    assert.match(publish, /actions: read/);
    assert.match(publish, /Gate binary pending/);
    // The job names the script matches are the ones the workflow declares.
    assert.match(wf, /name: Build, Sign & Attest \(\$\{\{ matrix\.target_name \}\}\)/);
  });
});
