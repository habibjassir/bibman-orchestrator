import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(__dirname, '..', 'src', 'skills', 'orchestrator');

/** @param {string} rel */
const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), 'utf8').replace(/\r\n/g, '\n');

// Contract tests for ADR 002 decisions 4–6: the skill text must keep these rules,
// since the coordinator only follows what the prompt says.
describe('/orchestrator approval gate and reporting rules (ADR 002, increment 2)', () => {
  const skill = read('SKILL.md');
  const templates = read('references/delegation-templates.md');
  const checklist = read('references/verification-checklist.md');
  const patterns = read('references/coordination-patterns.md');

  it('allows skipping the stop only with an explicit marker, and never by inference', () => {
    assert.match(skill, /argument-hint: ".*\[--approved\]"/);
    for (const doc of [skill, templates, checklist]) {
      assert.ok(doc.includes('`--approved`'), 'names --approved');
      assert.ok(doc.includes('Approved plan:'), 'names the Approved plan: line');
    }
    assert.match(skill, /Never infer approval from an imperative brief/);
    assert.match(skill, /absence of a human/);
    assert.match(skill, /If you cannot stop and wait, end with the plan and the approval question; do not proceed\./);
    assert.match(checklist, /An imperative brief or an unattended session is not approval\./);
  });

  it('prints the plan and states the pre-approval when it proceeds without waiting', () => {
    assert.match(skill, /\*\*Pre-approved runs\*\*.*print the plan anyway, state in one line that the run proceeds under explicit pre-approval/);
    assert.match(templates, /Proceeding under explicit pre-approval/);
    // The default ending still asks and still guarantees nothing was modified.
    assert.match(templates, /Reply with approval \(or requested adjustments\) to begin Wave 1\. No files have been modified\./);
  });

  it('asks coordinators to save steps', () => {
    assert.match(skill, /\*\*Coordinator step economy\.\*\*/);
    assert.match(skill, /launch every subagent of a wave in one message/);
    assert.match(skill, /wait for subagent notifications instead of polling/);
    assert.match(patterns, /\*\*Coordinator step count\*\*/);
  });

  it('never presents partial token counts as totals', () => {
    assert.match(skill, /Token figures appear only quoted from a `\/telemetry` run or labeled "harness-reported, partial"/);
    assert.match(templates, /labeled "harness-reported, partial"\. Never present partial counts as totals\./);
  });
});
