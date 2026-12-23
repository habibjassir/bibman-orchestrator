#!/usr/bin/env node
// @ts-check

/**
 * Decides whether a tag release can be published while a gate binary is missing.
 *
 * The harness bundles run the Node gate engine and need no binary, so a release does not wait for a runner that
 * GitHub never assigned: that build job ends `cancelled` without a single step. A build that started and did not
 * succeed is a real failure (it did not compile, or it broke the protocol conformance) and stops the release.
 *
 * Usage: node pending-binaries.mjs < jobs.json      (GitHub API: actions/runs/<id>/attempts/<n>/jobs)
 * Prints the pending targets, one per line. Exit codes: 0 = publish, 1 = do not publish.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const BUILD_JOB_RE = /^Build, Sign & Attest \((.+)\)$/;

/**
 * @param {Array<{ name: string, conclusion: string | null, steps?: unknown[] }>} jobs
 * @returns {{ pending: string[], failed: string[], built: string[] }}
 */
export function classifyBuildJobs(jobs) {
  /** @type {{ pending: string[], failed: string[], built: string[] }} */
  const out = { pending: [], failed: [], built: [] };
  for (const job of jobs) {
    const m = BUILD_JOB_RE.exec(job.name);
    if (!m) continue;
    if (job.conclusion === 'success') out.built.push(m[1]);
    else if (job.conclusion === 'cancelled' && Array.isArray(job.steps) && job.steps.length === 0) out.pending.push(m[1]);
    else out.failed.push(`${m[1]} (${job.conclusion ?? 'unfinished'})`);
  }
  return out;
}

/**
 * @param {string} raw the API response, or an array of jobs
 * @returns {{ code: number, stdout: string, stderr: string }}
 */
export function run(raw) {
  /** @type {any} */
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    return { code: 1, stdout: '', stderr: 'The jobs list is not valid JSON.\n' };
  }
  const jobs = Array.isArray(doc) ? doc : doc && doc.jobs;
  if (!Array.isArray(jobs)) return { code: 1, stdout: '', stderr: 'The jobs list has no "jobs" array.\n' };
  const { pending, failed, built } = classifyBuildJobs(jobs);
  if (failed.length > 0) return { code: 1, stdout: '', stderr: `Not publishing: gate builds failed: ${failed.join(', ')}.\n` };
  if (pending.length + built.length === 0) return { code: 1, stdout: '', stderr: 'Not publishing: no gate build jobs found in the list.\n' };
  return { code: 0, stdout: pending.map((t) => `${t}\n`).join(''), stderr: '' };
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const res = run(fs.readFileSync(0, 'utf8'));
  process.stdout.write(res.stdout);
  process.stderr.write(res.stderr);
  process.exitCode = res.code;
}
