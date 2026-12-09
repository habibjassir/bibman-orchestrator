import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as telemetry from '../skills/telemetry/scripts/telemetry.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const TELEMETRY_CLI = path.join(REPO_ROOT, 'skills', 'telemetry', 'scripts', 'telemetry.mjs');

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

function makeTempDir(prefix = 'bibman-telemetry-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runTelemetryCli(args) {
  const res = spawnSync(process.execPath, [TELEMETRY_CLI, ...args], {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024
  });
  if (res.error) throw res.error;
  return {
    status: res.status === null ? 1 : res.status,
    stdout: res.stdout || '',
    stderr: res.stderr || ''
  };
}

describe('Telemetry Pure Functions — Privacy & Path Redaction', () => {
  it('redactHomePath strips Windows, macOS, and Linux home directories without leaking usernames', () => {
    assert.equal(
      telemetry.redactHomePath('C:\\Users\\alice_dev\\.gemini\\antigravity\\brain\\abc\\transcript.jsonl', 'C:\\Users\\alice_dev'),
      '<HOME>/.gemini/antigravity/brain/abc/transcript.jsonl'
    );
    assert.equal(
      telemetry.redactHomePath('c:/users/alice_dev/.claude/projects/demo/s1.jsonl', 'C:\\Users\\alice_dev'),
      '<HOME>/.claude/projects/demo/s1.jsonl'
    );
    assert.equal(
      telemetry.redactHomePath('/Users/bob/.codex/sessions/2026/12/09/rollout.jsonl', '/Users/other'),
      '<HOME>/.codex/sessions/2026/12/09/rollout.jsonl'
    );
    assert.equal(
      telemetry.redactHomePath('/home/charlie/work/repo/skills/telemetry/SKILL.md', '/home/charlie'),
      '<HOME>/work/repo/skills/telemetry/SKILL.md'
    );
  });
});

describe('Telemetry Pure Functions — Deterministic Offline Token Estimator', () => {
  it('estimateTokensFromText handles empty strings, prose, code, and Unicode deterministically', () => {
    assert.deepEqual(telemetry.estimateTokensFromText(''), {
      bytes: 0,
      chars: 0,
      estimatedTokens: 0
    });

    const sampleA = '## Core Principles\n1. Immutable LAWS vs Mutable PROOF.';
    const sampleB = sampleA + '\n```js\nconst hash = crypto.createHash("sha256").update(buf).digest("hex");\n```';

    const estA = telemetry.estimateTokensFromText(sampleA);
    const estB = telemetry.estimateTokensFromText(sampleB);
    const estA2 = telemetry.estimateTokensFromText(sampleA);

    assert.deepEqual(estA, estA2);
    assert.ok(estA.estimatedTokens > 5 && estA.estimatedTokens < 30);
    assert.ok(estB.estimatedTokens > estA.estimatedTokens);
    assert.equal(estB.bytes, Buffer.byteLength(sampleB, 'utf8'));

    const unicodeEst = telemetry.estimateTokensFromText('Auditoría determinista 日本語テスト');
    assert.ok(unicodeEst.bytes > unicodeEst.chars);
    assert.ok(unicodeEst.estimatedTokens >= 5);
  });

  it('analyzeOfflineOverhead separates progressive disclosure layers L0..L4 and excludes zero-token scripts from prompt budget', () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, 'skills', 'demo', 'references'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'skills', 'demo', 'playbooks'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'skills', 'demo', 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(ws, 'agents'), { recursive: true });
    fs.mkdirSync(path.join(ws, '.proofstack'), { recursive: true });

    fs.writeFileSync(
      path.join(ws, 'skills', 'demo', 'SKILL.md'),
      [
        '---',
        'name: demo',
        'description: Demo skill for progressive token measurement.',
        '---',
        '',
        '# Demo Skill Body',
        'Detailed workflow instructions loaded only when /demo is invoked.'
      ].join('\n'),
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'skills', 'demo', 'references', 'ref.md'),
      '# Reference Doc\nOn-demand reference details that stay out of L0 and L1.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'skills', 'demo', 'playbooks', 'bugfix.md'),
      '# Bugfix Playbook\nStep-by-step regression law guide.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'skills', 'demo', 'scripts', 'helper.mjs'),
      'export function hugeZeroTokenScript() { return "' + 'x'.repeat(4000) + '"; }\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, 'agents', 'worker-lite.md'),
      '---\nname: worker-lite\nmodel: haiku\n---\n\nBounded low-tier worker prompt.\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(ws, '.proofstack', 'task-1.proof.json'),
      JSON.stringify({ status: 'ALL_LAWS_HOLD', workspaceFingerprint: 'a'.repeat(64) }, null, 2),
      'utf8'
    );

    const overhead = telemetry.analyzeOfflineOverhead(ws, { contextWindow: 100000 });
    assert.equal(overhead.contextWindow, 100000);
    assert.equal(overhead.layers.L0_catalogFrontmatter.filesCount, 1);
    assert.equal(overhead.layers.L1_skillBodies.filesCount, 1);
    assert.equal(overhead.layers.L2_onDemandReferences.filesCount, 2);
    assert.equal(overhead.layers.L3_subagentPrompts.filesCount, 1);
    assert.equal(overhead.layers.L4_gateArtifacts.filesCount, 1);

    assert.ok(overhead.layers.L0_catalogFrontmatter.estimatedTokens > 0);
    assert.ok(overhead.layers.L1_skillBodies.estimatedTokens > overhead.layers.L0_catalogFrontmatter.estimatedTokens);
    assert.equal(overhead.zeroTokenScripts.filesCount, 1);
    assert.ok(overhead.zeroTokenScripts.bytes >= 4000);
    assert.ok(overhead.summary.alwaysLoadedTokens === overhead.layers.L0_catalogFrontmatter.estimatedTokens);
    assert.ok(overhead.summary.alwaysLoadedPct < 1);
  });
});

describe('Telemetry Pure Functions — Declared Models & Multi-Harness Transcripts', () => {
  it('resolveDeclaredModels reads .agents/roles.json when present and falls back to agents/*.md frontmatter', () => {
    const openWs = makeTempDir();
    fs.mkdirSync(path.join(openWs, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(openWs, '.agents', 'roles.json'),
      JSON.stringify(
        {
          schemaVersion: '1.0',
          preset: 'openai',
          tiers: { highTier: 'gpt-4.1', lowTier: 'gpt-4.1-mini', readOnly: 'gpt-4.1-mini' },
          skills: ['proofstack'],
          roles: {
            lawgiver: { skill: 'proofstack', tier: 'highTier', model: 'gpt-4.1', access: 'law-write' },
            'worker-lite': { skill: 'proofstack', tier: 'lowTier', model: 'gpt-4.1-mini', access: 'owned-write' }
          }
        },
        null,
        2
      ),
      'utf8'
    );

    const openDeclared = telemetry.resolveDeclaredModels(openWs);
    assert.equal(openDeclared.preset, 'openai');
    assert.equal(openDeclared.coordinatorHighTier.declaredModel, 'gpt-4.1');
    assert.equal(openDeclared.coordinatorHighTier.inheritsSessionModel, false);
    assert.equal(openDeclared.roles['worker-lite'].declaredModel, 'gpt-4.1-mini');

    const repoDeclared = telemetry.resolveDeclaredModels(REPO_ROOT);
    assert.equal(repoDeclared.coordinatorHighTier.declaredModel, 'inherit');
    assert.equal(repoDeclared.coordinatorHighTier.inheritsSessionModel, true);
    assert.equal(repoDeclared.roles['lawgiver'].declaredModel, 'inherit');
    assert.equal(repoDeclared.roles['worker-lite'].declaredModel, 'haiku');
  });

  it('parses Antigravity parent + child subagent transcripts (including double-encoded tool args) and reconciles models', () => {
    const brainDir = makeTempDir();
    const parentId = '11111111-1111-4111-8111-111111111111';
    const childWorkerId = '22222222-2222-4222-8222-222222222222';
    const parentLogDir = path.join(brainDir, parentId, '.system_generated', 'logs');
    const childLogDir = path.join(brainDir, childWorkerId, '.system_generated', 'logs');
    fs.mkdirSync(parentLogDir, { recursive: true });
    fs.mkdirSync(childLogDir, { recursive: true });

    const parentTranscript = path.join(parentLogDir, 'transcript.jsonl');
    const childTranscript = path.join(childLogDir, 'transcript.jsonl');

    fs.writeFileSync(
      parentTranscript,
      [
        JSON.stringify({
          step_index: 0,
          source: 'USER_EXPLICIT',
          type: 'USER_INPUT',
          content: '/proofstack bugfix token race'
        }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-pro',
          input_tokens: 12000,
          cache_read_tokens: 8000,
          output_tokens: 600,
          tool_calls: [
            {
              name: 'invoke_subagent',
              args: {
                TypeName: '"worker-lite"',
                Role: '"Bounded Fix Worker"',
                Model: '"flash"',
                Prompt: '"Fix owned file"'
              }
            }
          ]
        }),
        JSON.stringify({
          step_index: 2,
          source: 'MODEL',
          type: 'GENERIC',
          content: `Subagent launched successfully. conversationId: ${childWorkerId}`
        }),
        JSON.stringify({
          step_index: 3,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-pro',
          input_tokens: 4000,
          cache_read_tokens: 12000,
          output_tokens: 300
        })
      ].join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      childTranscript,
      [
        JSON.stringify({
          step_index: 0,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-flash',
          input_tokens: 3000,
          cache_read_tokens: 1000,
          output_tokens: 450
        }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          model: 'gemini-2.5-flash',
          input_tokens: 2000,
          cache_read_tokens: 2500,
          output_tokens: 250
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const observed = telemetry.parseTranscriptTree([parentTranscript]);
    assert.equal(observed.harnessesDetected[0], 'antigravity');
    assert.deepEqual(observed.coordinator.observedModels, ['gemini-2.5-pro']);
    assert.equal(observed.coordinator.steps, 2);
    assert.equal(observed.coordinator.usage.inputTokens, 16000);
    assert.equal(observed.coordinator.usage.cacheReadTokens, 20000);
    assert.equal(observed.coordinator.usage.outputTokens, 900);

    assert.equal(observed.subagents.length, 1);
    assert.equal(observed.subagents[0].agentType, 'worker-lite');
    assert.equal(observed.subagents[0].roleLabel, 'Bounded Fix Worker');
    assert.equal(observed.subagents[0].requestedModel, 'flash');
    assert.deepEqual(observed.subagents[0].observedModels, ['gemini-2.5-flash']);
    assert.equal(observed.subagents[0].usage.inputTokens, 5000);
    assert.equal(observed.subagents[0].usage.cacheReadTokens, 3500);
    assert.equal(observed.subagents[0].usage.outputTokens, 700);

    const agyDeclared = telemetry.resolveDeclaredModels(REPO_ROOT, { preset: 'antigravity' });
    const reconciliation = telemetry.reconcileModels(agyDeclared, observed);
    assert.equal(reconciliation.coordinator.status, 'INHERITED_RESOLVED');
    assert.equal(reconciliation.coordinator.resolvedModel, 'gemini-2.5-pro');
    const workerRec = reconciliation.subagentInvocations[0];
    assert.equal(workerRec.agentType, 'worker-lite');
    assert.equal(workerRec.declaredModel, 'flash');
    assert.equal(workerRec.status, 'MATCH');
  });

  it('parses Claude Code session + subagents/*.jsonl deduplicating streaming message IDs and detecting drift', () => {
    const claudeDir = makeTempDir();
    const sessionFile = path.join(claudeDir, 'sess-abc.jsonl');
    const subagentsDir = path.join(claudeDir, 'sess-abc', 'subagents');
    fs.mkdirSync(subagentsDir, { recursive: true });

    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'msg_01',
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 1500,
              cache_creation_input_tokens: 4000,
              cache_read_input_tokens: 10000,
              output_tokens: 80
            },
            content: [{ type: 'text', text: 'Planning waves...' }]
          }
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            id: 'msg_01',
            model: 'claude-opus-4-6',
            usage: {
              input_tokens: 1500,
              cache_creation_input_tokens: 4000,
              cache_read_input_tokens: 10000,
              output_tokens: 320
            },
            content: [
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'Agent',
                input: {
                  subagent_type: 'worker-lite',
                  description: 'Run gate loop',
                  model: 'sonnet'
                }
              }
            ]
          }
        })
      ].join('\n') + '\n',
      'utf8'
    );

    fs.writeFileSync(
      path.join(subagentsDir, 'agent-worker1.jsonl'),
      JSON.stringify({
        type: 'assistant',
        agentId: 'worker1',
        message: {
          id: 'msg_sub_01',
          model: 'claude-sonnet-4-6',
          usage: {
            input_tokens: 900,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 2100,
            output_tokens: 400
          }
        }
      }) + '\n',
      'utf8'
    );

    const observed = telemetry.parseTranscriptTree([sessionFile]);
    assert.equal(observed.harnessesDetected[0], 'claude-code');
    assert.deepEqual(observed.coordinator.observedModels, ['claude-opus-4-6']);
    assert.equal(observed.coordinator.usage.inputTokens, 1500);
    assert.equal(observed.coordinator.usage.cacheWriteTokens, 4000);
    assert.equal(observed.coordinator.usage.cacheReadTokens, 10000);
    assert.equal(observed.coordinator.usage.outputTokens, 320);
    assert.equal(observed.subagents.length, 1);
    assert.deepEqual(observed.subagents[0].observedModels, ['claude-sonnet-4-6']);

    const strictDeclared = telemetry.resolveDeclaredModels(REPO_ROOT, { preset: 'tiered-strict' });
    const reconciliation = telemetry.reconcileModels(strictDeclared, observed);
    assert.equal(reconciliation.coordinator.status, 'MATCH');
    assert.equal(reconciliation.subagentInvocations[0].declaredModel, 'haiku');
    assert.equal(reconciliation.subagentInvocations[0].status, 'OVERRIDE_OR_DRIFT');
  });

  it('parses Codex CLI and Gemini CLI transcripts and marks missing model/tokens as UNVERIFIED_BY_HARNESS', () => {
    const dir = makeTempDir();
    const codexPath = path.join(dir, 'codex-rollout.jsonl');
    fs.writeFileSync(
      codexPath,
      [
        JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-4.1' } }),
        JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'token_count',
            info: {
              last_token_usage: {
                input_tokens: 5000,
                cached_input_tokens: 3000,
                output_tokens: 400,
                reasoning_output_tokens: 150
              }
            }
          }
        })
      ].join('\n') + '\n',
      'utf8'
    );

    const codexObs = telemetry.parseTranscriptTree([codexPath]);
    assert.equal(codexObs.harnessesDetected[0], 'codex');
    assert.deepEqual(codexObs.coordinator.observedModels, ['gpt-4.1']);
    assert.equal(codexObs.coordinator.usage.inputTokens, 5000);
    assert.equal(codexObs.coordinator.usage.cacheReadTokens, 3000);
    assert.equal(codexObs.coordinator.usage.outputTokens, 400);
    assert.equal(codexObs.coordinator.usage.thinkingTokens, 150);

    const geminiPath = path.join(dir, 'session-2026.json');
    fs.writeFileSync(
      geminiPath,
      JSON.stringify({
        sessionId: 'gem-1',
        messages: [
          { type: 'user', content: 'Audit code' },
          {
            type: 'gemini',
            model: 'gemini-2.5-pro',
            tokens: { input: 6200, output: 510, cached: 4100, thoughts: 290, total: 11100 }
          }
        ]
      }),
      'utf8'
    );

    const gemObs = telemetry.parseTranscriptTree([geminiPath]);
    assert.equal(gemObs.harnessesDetected[0], 'gemini-cli');
    assert.deepEqual(gemObs.coordinator.observedModels, ['gemini-2.5-pro']);
    assert.equal(gemObs.coordinator.usage.inputTokens, 6200);
    assert.equal(gemObs.coordinator.usage.cacheReadTokens, 4100);
    assert.equal(gemObs.coordinator.usage.outputTokens, 510);
    assert.equal(gemObs.coordinator.usage.thinkingTokens, 290);

    const opaquePath = path.join(dir, 'opaque.jsonl');
    fs.writeFileSync(opaquePath, JSON.stringify({ event: 'custom_step', text: 'hello' }) + '\n', 'utf8');
    const opaqueObs = telemetry.parseTranscriptTree([opaquePath]);
    const rec = telemetry.reconcileModels(telemetry.resolveDeclaredModels(REPO_ROOT), opaqueObs);
    assert.equal(rec.coordinator.status, 'UNVERIFIED_BY_HARNESS');
  });
});

describe('Telemetry CLI — End-to-End Subcommands & Privacy Defaults', () => {
  it('models, tokens, and report --json work on repository root without touching home directories by default', () => {
    const modelsRes = runTelemetryCli(['models', '--workspace', REPO_ROOT, '--json']);
    assert.equal(modelsRes.status, 0, modelsRes.stderr);
    const modelsJson = JSON.parse(modelsRes.stdout);
    assert.equal(modelsJson.schemaVersion, '1.0');
    assert.equal(modelsJson.declared.coordinatorHighTier.declaredModel, 'inherit');
    assert.equal(modelsJson.reconciliation.coordinator.status, 'UNVERIFIED_BY_HARNESS');
    assert.doesNotMatch(modelsRes.stdout, /[A-Za-z]:\\Users\\|\/Users\/[^<]|\/home\/[^<]/);

    const tokensRes = runTelemetryCli(['tokens', '--workspace', REPO_ROOT, '--json']);
    assert.equal(tokensRes.status, 0, tokensRes.stderr);
    const tokensJson = JSON.parse(tokensRes.stdout);
    assert.ok(tokensJson.offlineOverhead.layers.L0_catalogFrontmatter.filesCount >= 3);
    assert.equal(tokensJson.observedUsage, null);
    assert.doesNotMatch(tokensRes.stdout, /[A-Za-z]:\\Users\\|\/Users\/[^<]|\/home\/[^<]/);

    const reportTextRes = runTelemetryCli(['report', '--workspace', REPO_ROOT]);
    assert.equal(reportTextRes.status, 0, reportTextRes.stderr);
    assert.match(reportTextRes.stdout, /Model Execution Matrix/i);
    assert.match(reportTextRes.stdout, /Offline Token Overhead/i);
    assert.doesNotMatch(reportTextRes.stdout, /[A-Za-z]:\\Users\\|\/Users\/[^<]|\/home\/[^<]/);
  });

  it('returns exit code 2 on unknown subcommands, bad flags, or missing --transcript path', () => {
    for (const badArgs of [
      [],
      ['unknown-cmd'],
      ['models', '--transcript', '/nonexistent/path/to/transcript.jsonl'],
      ['tokens', '--context-window', 'not-a-number']
    ]) {
      const res = runTelemetryCli(badArgs);
      assert.equal(res.status, 2, `Expected exit code 2 for args: ${badArgs.join(' ')}`);
    }
  });
});
