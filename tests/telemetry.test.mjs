import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import * as telemetry from '../src/skills/telemetry/scripts/telemetry.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const TELEMETRY_CLI = path.join(REPO_ROOT, 'src', 'skills', 'telemetry', 'scripts', 'telemetry.mjs');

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

  it('the doctor table in .bibman/models.resolved.json is the declared model for the run, unless --preset is given (ADR 005)', () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.agents', 'roles.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        tiers: { highTier: 'inherit' },
        roles: { implementer: { skill: 'orchestrator', tier: 'midTier', model: 'sonnet', access: 'owned-write' } }
      })
    );
    fs.mkdirSync(path.join(ws, '.bibman'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.bibman', 'models.resolved.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        writtenAt: '2026-12-13T00:00:00.000Z',
        harness: 'claude',
        roles: {
          implementer: { tier: 'midTier', model: 'opus', effort: null, source: 'invocation', launchModel: 'opus' },
          explorer: { tier: 'readOnly', model: 'sonnet', effort: 'low', source: 'bundle', launchModel: null }
        }
      })
    );
    const declared = telemetry.resolveDeclaredModels(ws);
    assert.equal(declared.roles.implementer.declaredModel, 'opus');
    assert.equal(declared.roles.implementer.modelSource, 'run:invocation');
    assert.equal(declared.roles.implementer.launchModel, 'opus');
    assert.equal(declared.roles.explorer.declaredModel, 'sonnet');
    assert.equal(declared.roles.explorer.effort, 'low');
    assert.equal(declared.roles.explorer.skill, 'orchestrator');
    assert.match(declared.source, /\.bibman\/models\.resolved\.json$/);

    const usage = { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 5, thinkingTokens: 0, totalTokens: 15 };
    const observed = {
      harnessesDetected: ['claude-code'],
      coordinator: { observedModels: [], steps: 0, usage: { ...usage, totalTokens: 0 }, stepContexts: [] },
      subagents: [
        { agentType: 'bibman-orchestrator:implementer', roleLabel: null, requestedModel: 'opus', observedModels: ['claude-opus-5-5'], steps: 2, usage, stepContexts: [] }
      ],
      failedLaunches: []
    };
    const rec = telemetry.reconcileModels(declared, /** @type {any} */ (observed));
    assert.equal(rec.subagentInvocations[0].status, 'MATCH');

    // An explicit preset is a what-if view: the run table does not apply.
    assert.equal(telemetry.resolveDeclaredModels(ws, { preset: 'default' }).roles.implementer.declaredModel, 'sonnet');
    // A malformed table is ignored, not fatal.
    fs.writeFileSync(path.join(ws, '.bibman', 'models.resolved.json'), '{ nope');
    assert.equal(telemetry.resolveDeclaredModels(ws).roles.implementer.declaredModel, 'sonnet');
  });

  it('reads declared models from the roles.json of a plugin passed with --plugin-dir', () => {
    const ws = makeTempDir();
    const plugin = makeTempDir();
    fs.writeFileSync(
      path.join(plugin, 'roles.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        preset: 'default',
        tiers: { highTier: 'inherit' },
        roles: { explorer: { skill: 'orchestrator', tier: 'readOnly', model: 'sonnet', access: 'read-only', modelSource: 'preset' } }
      })
    );
    const declared = telemetry.resolveDeclaredModels(ws, { pluginDirs: [plugin] });
    assert.equal(declared.source, '--plugin-dir roles.json');
    assert.equal(declared.roles.explorer.declaredModel, 'sonnet');
    assert.equal(declared.roles.explorer.modelSource, 'preset');
    // The workspace's own .agents/roles.json still comes first.
    fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
    fs.writeFileSync(
      path.join(ws, '.agents', 'roles.json'),
      JSON.stringify({ schemaVersion: '1.0', roles: { explorer: { skill: 'orchestrator', tier: 'readOnly', model: 'haiku', access: 'read-only' } } })
    );
    assert.equal(telemetry.resolveDeclaredModels(ws, { pluginDirs: [plugin] }).roles.explorer.declaredModel, 'haiku');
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

describe('Telemetry Budgets — OVER_BUDGET per role and coordinator (schema v2, ADR 002)', () => {
  /** Coordinator figures from a real /security-audit run that burned 20.4M tokens. */
  const burnRun = {
    steps: 92,
    usage: { inputTokens: 990911, cacheReadTokens: 15836093, cacheWriteTokens: 0, outputTokens: 142325, thinkingTokens: 0, totalTokens: 16969329 }
  };
  const leanRun = {
    steps: 18,
    usage: { inputTokens: 90000, cacheReadTokens: 450000, cacheWriteTokens: 0, outputTokens: 20000, thinkingTokens: 0, totalTokens: 560000 }
  };

  /** Price table for tests: round numbers so expected costs are easy to check by hand. */
  const testPricing = telemetry.normalizePriceTable(
    {
      asOf: '2026-12-11',
      source: 'test',
      currency: 'USD',
      models: { 'model-a': { input: 2, output: 10, cacheReadMultiplier: 0.05, cacheWriteMultiplier: 1.25 } }
    },
    'test pricing'
  );

  it('evaluateBudget flags the 92-step coordinator on steps; deprecated v1 keys only warn', () => {
    const budget = { maxSteps: 25, maxAvgContextTokens: 60000 };
    const burn = telemetry.evaluateBudget(budget, burnRun, { pricing: testPricing });
    assert.equal(burn.status, 'OVER_BUDGET');
    assert.equal(burn.avgContextTokens, 182902);
    assert.deepEqual(burn.breaches.map((b) => b.metric), ['steps']);
    assert.deepEqual(burn.warnings, [
      { metric: 'avgContextTokens', limit: 60000, observed: 182902, deprecatedKey: 'maxAvgContextTokens' }
    ]);
    assert.deepEqual(burn.deprecatedKeys, ['maxAvgContextTokens']);

    // Over the deprecated limit alone is a warning, not OVER_BUDGET.
    const onlyDeprecated = telemetry.evaluateBudget({ maxAvgContextTokens: 60000 }, burnRun, { pricing: testPricing });
    assert.equal(onlyDeprecated.status, 'WITHIN_BUDGET');
    assert.equal(onlyDeprecated.warnings.length, 1);

    const lean = telemetry.evaluateBudget(budget, leanRun, { pricing: testPricing });
    assert.equal(lean.status, 'WITHIN_BUDGET');
    assert.equal(lean.avgContextTokens, 30000);
    assert.deepEqual(lean.breaches, []);
    assert.deepEqual(lean.warnings, []);

    assert.equal(telemetry.evaluateBudget(null, burnRun, { pricing: testPricing }).status, 'NO_BUDGET');
    assert.equal(telemetry.evaluateBudget(budget, null, { pricing: testPricing }).status, 'UNVERIFIED_BY_HARNESS');
  });

  it('evaluateBudget checks new tokens, estimated cost and growth above the baseline', () => {
    const usage = { inputTokens: 100, cacheReadTokens: 1000000, cacheWriteTokens: 20000, outputTokens: 5000, thinkingTokens: 0, totalTokens: 1025100 };
    const run = {
      steps: 4,
      usage,
      usageByModel: { 'model-a': usage },
      contextPerStep: [80000, 90000, 120000, 100000]
    };
    // new = 100 + 20000 + 5000; cost = (100*2 + 20000*2*1.25 + 1000000*2*0.05 + 5000*10) / 1e6
    const within = telemetry.evaluateBudget(
      { maxNewTokens: 30000, maxEstimatedCostUsd: 0.25, maxOverheadAboveBaselineTokens: 50000 },
      run,
      { pricing: testPricing }
    );
    assert.equal(within.newTokens, 25100);
    assert.equal(within.estimatedCostUsd, 0.2002);
    assert.equal(within.baselineContextTokens, 80000);
    assert.equal(within.peakContextTokens, 120000);
    assert.equal(within.overheadAboveBaselineTokens, 40000);
    assert.equal(within.status, 'WITHIN_BUDGET');

    // A first step with no context (compaction boundary, resumed session) is not the baseline.
    const resumed = telemetry.evaluateBudget(
      { maxOverheadAboveBaselineTokens: 50000 },
      { ...run, contextPerStep: [0, 80000, 120000] },
      { pricing: testPricing }
    );
    assert.equal(resumed.baselineContextTokens, 80000);
    assert.equal(resumed.overheadAboveBaselineTokens, 40000);
    const noContext = telemetry.runCostFields({ usage, contextPerStep: [0, 0] }, testPricing);
    assert.equal(noContext.baselineContextTokens, null);
    assert.equal(noContext.peakContextTokens, null);

    const over = telemetry.evaluateBudget(
      { maxNewTokens: 20000, maxEstimatedCostUsd: 0.2, maxOverheadAboveBaselineTokens: 30000 },
      run,
      { pricing: testPricing }
    );
    assert.equal(over.status, 'OVER_BUDGET');
    assert.deepEqual(over.breaches, [
      { metric: 'newTokens', limit: 20000, observed: 25100 },
      { metric: 'estimatedCostUsd', limit: 0.2, observed: 0.2002 },
      { metric: 'overheadAboveBaselineTokens', limit: 30000, observed: 40000 }
    ]);
  });

  it('evaluateBudget reports UNPRICED when a cost budget meets a model with no price', () => {
    const usage = { inputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 10, thinkingTokens: 0, totalTokens: 20 };
    const run = { steps: 1, usage, usageByModel: { 'model-z': usage }, contextPerStep: [10] };
    const unpriced = telemetry.evaluateBudget({ maxEstimatedCostUsd: 1 }, run, { pricing: testPricing });
    assert.equal(unpriced.status, 'UNPRICED');
    assert.equal(unpriced.estimatedCostUsd, null);
    assert.deepEqual(unpriced.unpricedModels, ['model-z']);
    // Another breach still wins over UNPRICED.
    const over = telemetry.evaluateBudget({ maxEstimatedCostUsd: 1, maxSteps: 1 }, { ...run, steps: 3 }, { pricing: testPricing });
    assert.equal(over.status, 'OVER_BUDGET');
  });

  it('estimateCostUsd bills thinking as output, skips idle models, and never guesses an unknown model', () => {
    const a = { inputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 100, thinkingTokens: 100, totalTokens: 1200 };
    const idle = { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, thinkingTokens: 0, totalTokens: 0 };
    assert.deepEqual(telemetry.estimateCostUsd({ 'model-a': a, 'model-z': idle }, testPricing), {
      estimatedCostUsd: 0.004,
      unpricedModels: []
    });
    assert.deepEqual(telemetry.estimateCostUsd({ 'model-a': a, '': a }, testPricing), {
      estimatedCostUsd: null,
      unpricedModels: ['unknown']
    });
    assert.deepEqual(telemetry.estimateCostUsd(undefined, testPricing), { estimatedCostUsd: null, unpricedModels: [] });
  });

  it('normalizeBudget fails closed on unknown keys, coordinator-only keys on roles, and invalid limits', () => {
    assert.deepEqual(telemetry.normalizeBudget({ maxSteps: 20 }, 'b'), { maxSteps: 20 });
    assert.deepEqual(telemetry.normalizeBudget({ maxEstimatedCostUsd: 0.5, maxNewTokens: 1000 }, 'b'), {
      maxEstimatedCostUsd: 0.5,
      maxNewTokens: 1000
    });
    assert.deepEqual(
      telemetry.normalizeBudget({ maxOverheadAboveBaselineTokens: 40000 }, 'c', { scope: 'coordinator' }),
      { maxOverheadAboveBaselineTokens: 40000 }
    );
    assert.equal(telemetry.normalizeBudget(undefined, 'b'), null);
    assert.throws(() => telemetry.normalizeBudget({ maxOverheadAboveBaselineTokens: 40000 }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxStep: 20 }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxSteps: 0 }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxSteps: '20' }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxNewTokens: 1.5 }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxEstimatedCostUsd: 0 }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget({ maxEstimatedCostUsd: '1' }, 'b'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizeBudget([20], 'b'), telemetry.ConfigError);
  });

  it('pricing.json ships with the skill, validates fail-closed, and a missing file prices nothing', () => {
    const shipped = telemetry.loadPricing();
    assert.ok(shipped.asOf && shipped.source);
    assert.ok(Object.hasOwn(shipped.models, 'claude-opus-5-5'));
    for (const m of ['claude-sonnet-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5']) assert.ok(Object.hasOwn(shipped.models, m), m);
    assert.throws(() => telemetry.normalizePriceTable({ asOf: 'x', source: 'y', currency: 'USD', models: { m: { input: 1, output: 1, cacheReadMultiplier: 0.1, cacheWriteMultiplier: 1, maxPromptTokens: 0 } } }, 'p'), telemetry.ConfigError);
    const missing = telemetry.loadPricing(path.join(makeTempDir(), 'none.json'));
    assert.deepEqual(Object.keys(missing.models), []);
    assert.throws(() => telemetry.normalizePriceTable({ asOf: 'x', source: 'y', currency: 'USD', models: { m: { input: -1, output: 1, cacheReadMultiplier: 0.1, cacheWriteMultiplier: 1 } } }, 'p'), telemetry.ConfigError);
    assert.throws(() => telemetry.normalizePriceTable({ source: 'y', currency: 'USD', models: {} }, 'p'), telemetry.ConfigError);
    const bad = path.join(makeTempDir(), 'bad.json');
    fs.writeFileSync(bad, '{not json');
    assert.throws(() => telemetry.loadPricing(bad), telemetry.ConfigError);
  });

  it('reconcileModels adds budgetStatus beside the unchanged model status, from roles.json budgets', () => {
    const declared = telemetry.resolveDeclaredModels(REPO_ROOT, { preset: 'antigravity' });
    // Calibrated defaults from roles.json (docs/budgets.md).
    assert.deepEqual(declared.coordinatorHighTier.budget, { maxSteps: 73, maxNewTokens: 570000, maxOverheadAboveBaselineTokens: 155000 });
    assert.deepEqual(declared.roles['security-scout'].budget, { maxSteps: 7, maxNewTokens: 40000 });
    assert.deepEqual(declared.roles['lawgiver'].budget, { maxSteps: 18, maxNewTokens: 95000 });
    // Fixed budgets below keep this test about the verdict, not about the current defaults.
    declared.coordinatorHighTier.budget = null;
    declared.roles['security-auditor'].budget = { maxSteps: 10, maxTotalTokens: 250000 };
    declared.roles['security-scout'].budget = { maxSteps: 12, maxTotalTokens: 200000 };

    const observed = {
      transcriptsAnalyzed: [],
      harnessesDetected: ['antigravity'],
      coordinator: { observedModels: ['Gemini 4 Carbon (High)'], ...burnRun },
      subagents: [
        {
          agentType: 'security-auditor', roleLabel: 'group 1', requestedModel: null, observedModels: ['Gemini 4 Carbon (High)'],
          transcriptPath: null, steps: 20,
          usage: { inputTokens: 100000, cacheReadTokens: 1300000, cacheWriteTokens: 0, outputTokens: 68236, thinkingTokens: 0, totalTokens: 1468236 }
        },
        {
          agentType: 'security-scout', roleLabel: 'slice A', requestedModel: null, observedModels: ['Gemini 3.5 Flash-Lite'],
          transcriptPath: null, steps: 9,
          usage: { inputTokens: 10000, cacheReadTokens: 30000, cacheWriteTokens: 0, outputTokens: 6106, thinkingTokens: 0, totalTokens: 46106 }
        },
        {
          agentType: 'constructor', roleLabel: null, requestedModel: null, observedModels: [],
          transcriptPath: null, steps: 1,
          usage: { inputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 1, thinkingTokens: 0, totalTokens: 2 }
        }
      ],
      totals: { coordinatorTokens: 0, subagentTokens: 0, grandTotalTokens: 0, cacheHitRatePct: 0, delegatedTokenSharePct: 0 }
    };
    const rec = telemetry.reconcileModels(declared, /** @type {any} */ (observed), { pricing: testPricing });
    assert.equal(rec.coordinator.status, 'INHERITED_RESOLVED');
    assert.equal(rec.coordinator.budgetStatus, 'NO_BUDGET');
    assert.equal(rec.coordinator.avgContextTokens, 182902);
    assert.equal(rec.coordinator.newTokens, 990911 + 142325);

    const [auditor, scout, odd] = rec.subagentInvocations;
    assert.equal(auditor.status, 'INHERITED_RESOLVED');
    assert.equal(auditor.budgetStatus, 'OVER_BUDGET');
    assert.deepEqual(auditor.budgetBreaches, [{ metric: 'steps', limit: 10, observed: 20 }]);
    assert.deepEqual(auditor.budgetWarnings, [
      { metric: 'totalTokens', limit: 250000, observed: 1468236, deprecatedKey: 'maxTotalTokens' }
    ]);
    assert.deepEqual(auditor.deprecatedBudgetKeys, ['maxTotalTokens']);
    assert.equal(scout.status, 'MATCH');
    assert.equal(scout.budgetStatus, 'WITHIN_BUDGET');
    assert.equal(odd.declaredModel, null);
    assert.equal(odd.budgetStatus, 'NO_BUDGET');
  });

  it('.agents/roles.json budgets override the catalog, and an invalid one is a ConfigError (exit 2 on the CLI)', () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
    const manifest = {
      schemaVersion: '1.0',
      preset: 'antigravity',
      tiers: { highTier: 'inherit', lowTier: 'flash', readOnly: 'flash_lite' },
      coordinatorBudget: { maxSteps: 30 },
      skills: ['security-audit'],
      roles: {
        'security-scout': { skill: 'security-audit', tier: 'readOnly', model: 'flash_lite', access: 'read-only', budget: { maxSteps: 5 } },
        'security-auditor': { skill: 'security-audit', tier: 'highTier', model: 'inherit', access: 'read-only' }
      }
    };
    fs.writeFileSync(path.join(ws, '.agents', 'roles.json'), JSON.stringify(manifest), 'utf8');
    const declared = telemetry.resolveDeclaredModels(ws);
    assert.deepEqual(declared.coordinatorHighTier.budget, { maxSteps: 30 });
    assert.deepEqual(declared.roles['security-scout'].budget, { maxSteps: 5 });
    assert.equal(declared.roles['security-auditor'].budget.maxNewTokens, 65000, 'falls back to roles.json');

    manifest.roles['security-scout'].budget = { maxSteps: -1 };
    fs.writeFileSync(path.join(ws, '.agents', 'roles.json'), JSON.stringify(manifest), 'utf8');
    assert.throws(() => telemetry.resolveDeclaredModels(ws), telemetry.ConfigError);
    const res = runTelemetryCli(['models', '--workspace', ws, '--json']);
    assert.equal(res.status, 2, res.stderr);
  });

  it('CLI: a coordinator-only key on a role budget exits 2; the report prints estimates and deprecation notes', () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
    const manifest = {
      schemaVersion: '1.0',
      tiers: { highTier: 'inherit', lowTier: 'haiku', readOnly: 'sonnet' },
      coordinatorBudget: { maxSteps: 30, maxAvgContextTokens: 60000 },
      roles: { explorer: { skill: 'orchestrator', tier: 'readOnly', model: 'sonnet', access: 'read-only', budget: { maxOverheadAboveBaselineTokens: 1 } } }
    };
    fs.writeFileSync(path.join(ws, '.agents', 'roles.json'), JSON.stringify(manifest));
    const bad = runTelemetryCli(['models', '--workspace', ws]);
    assert.equal(bad.status, 2, bad.stderr);
    assert.match(bad.stderr, /unknown key "maxOverheadAboveBaselineTokens"/);

    delete manifest.roles.explorer.budget;
    fs.writeFileSync(path.join(ws, '.agents', 'roles.json'), JSON.stringify(manifest));
    const session = path.join(ws, 'session.jsonl');
    const line = (id, step) => JSON.stringify({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 10, cache_read_input_tokens: step, cache_creation_input_tokens: 100, output_tokens: 50 }, content: [] } });
    fs.writeFileSync(session, [line('m1', 70000), line('m2', 90000)].join('\n') + '\n');
    const ok = runTelemetryCli(['models', '--workspace', ws, '--transcript', session]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /new=320 \| est≈\$\d+\.\d{4}/);
    assert.match(ok.stdout, /baseline_context=70110 overhead=20000/);
    assert.match(ok.stdout, /DEPRECATED budget keys maxAvgContextTokens \(warning only: avgContextTokens 80110 > 60000\)/);
  });

  it('SEC-03: rejects Object.prototype --preset keys (toString, constructor) with ConfigError exit 2', () => {
    for (const badPreset of ['toString', 'constructor', '__proto__']) {
      assert.throws(
        () => telemetry.resolveDeclaredModels(REPO_ROOT, { preset: badPreset }),
        telemetry.ConfigError
      );
      const res = runTelemetryCli(['models', '--workspace', REPO_ROOT, '--preset', badPreset]);
      assert.equal(res.status, 2, `Expected exit 2 for --preset ${badPreset}`);
      assert.match(res.stderr, /CONFIG_ERROR/);
    }
  });
});

describe('Telemetry Claude Code Attribution — agentId pairing, failed launches, synthetic messages', () => {
  /**
   * @param {string} id
   * @param {string} model
   * @param {{ input?: number, cr?: number, cw?: number, out?: number }} u
   * @param {object[]} [content]
   */
  const assistantLine = (id, model, u, content = []) =>
    JSON.stringify({
      type: 'assistant',
      message: {
        id,
        model,
        usage: {
          input_tokens: u.input || 0,
          cache_read_input_tokens: u.cr || 0,
          cache_creation_input_tokens: u.cw || 0,
          output_tokens: u.out || 0
        },
        content
      }
    });
  /**
   * @param {string} toolUseId
   * @param {string} role
   * @param {string} description
   */
  const agentCall = (toolUseId, role, description) => ({
    type: 'tool_use',
    id: toolUseId,
    name: 'Agent',
    input: { subagent_type: role, description }
  });
  /**
   * @param {string} toolUseId
   * @param {{ agentId?: string, isError?: boolean }} opts
   */
  const toolResultLine = (toolUseId, { agentId, isError } = {}) =>
    JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError === true, content: 'x' }]
      },
      toolUseResult: agentId ? { status: 'async_launched', agentId } : 'Error: agent has no tools'
    });

  /** Builds a session whose failed launches come first, so order-based pairing would shift every label. */
  function writeSession() {
    const dir = makeTempDir();
    const sessionFile = path.join(dir, 'sess.jsonl');
    const subDir = path.join(dir, 'sess', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    fs.writeFileSync(
      sessionFile,
      [
        assistantLine('m1', 'claude-opus-5-5', { input: 10, cr: 1000, cw: 100, out: 50 }, [
          agentCall('toolu_fail', 'bibman-orchestrator:implementer', 'WU-A rejected launch'),
          agentCall('toolu_dead', 'bibman-orchestrator:implementer', 'WU-B died before first step')
        ]),
        toolResultLine('toolu_fail', { isError: true }),
        toolResultLine('toolu_dead', { agentId: 'aDead' }),
        assistantLine('m2', 'claude-opus-5-5', { input: 5, cr: 2000, cw: 0, out: 20 }, [
          agentCall('toolu_impl', 'general-purpose', 'WU-A implementation'),
          agentCall('toolu_rev', 'reviewer', 'Independent review')
        ]),
        toolResultLine('toolu_impl', { agentId: 'bImpl' }),
        toolResultLine('toolu_rev', { agentId: 'aRev' }),
        assistantLine('syn1', '<synthetic>', {}, [{ type: 'text', text: 'Request interrupted' }])
      ].join('\n') + '\n',
      'utf8'
    );
    // aRev sorts before bImpl, the reverse of launch order.
    fs.writeFileSync(
      path.join(subDir, 'agent-aRev.jsonl'),
      assistantLine('r1', 'claude-sonnet-5-5', { input: 1, cr: 300, cw: 30, out: 3 }) + '\n'
    );
    fs.writeFileSync(
      path.join(subDir, 'agent-aRev.meta.json'),
      JSON.stringify({ agentType: 'reviewer', description: 'Independent review', toolUseId: 'toolu_rev' })
    );
    fs.writeFileSync(
      path.join(subDir, 'agent-bImpl.jsonl'),
      assistantLine('i1', 'claude-sonnet-5-5', { input: 2, cr: 700, cw: 70, out: 7 }) + '\n'
    );
    return { sessionFile };
  }

  it('pairs launches to transcripts by tool_use id / agentId and reports failed launches apart', () => {
    const { sessionFile } = writeSession();
    const observed = telemetry.parseTranscriptTree([sessionFile]);

    assert.deepEqual(
      observed.subagents.map((s) => [s.roleLabel, s.agentId, s.usage.totalTokens]),
      [
        ['WU-A implementation', 'bImpl', 779],
        ['Independent review', 'aRev', 334]
      ]
    );
    assert.deepEqual(observed.failedLaunches, [
      { agentType: 'bibman-orchestrator:implementer', roleLabel: 'WU-A rejected launch', reason: 'launch-error' },
      { agentType: 'bibman-orchestrator:implementer', roleLabel: 'WU-B died before first step', reason: 'no-transcript' }
    ]);
    assert.equal(observed.totals.subagentTokens, 779 + 334);
  });

  it('ignores <synthetic> messages as models and steps', () => {
    const { sessionFile } = writeSession();
    const observed = telemetry.parseTranscriptTree([sessionFile]);
    assert.deepEqual(observed.coordinator.observedModels, ['claude-opus-5-5']);
    assert.equal(observed.coordinator.steps, 2);
  });

  it('reports newTokens as the grand total minus cache re-reads', () => {
    const { sessionFile } = writeSession();
    const { totals } = telemetry.parseTranscriptTree([sessionFile]);
    assert.equal(totals.cacheReadTokens, 1000 + 2000 + 300 + 700);
    assert.equal(totals.newTokens, totals.grandTotalTokens - totals.cacheReadTokens);
    assert.equal(totals.newTokens, 10 + 100 + 50 + 5 + 20 + 1 + 30 + 3 + 2 + 70 + 7);
  });

  it('estimates cost per run and for the session, and makes the session total null when one run is unpriced', () => {
    const { sessionFile } = writeSession();
    const pricing = telemetry.normalizePriceTable(
      {
        asOf: '2026-12-11', source: 'test', currency: 'USD',
        models: {
          'claude-opus-5-5': { input: 4, output: 20, cacheReadMultiplier: 0.05, cacheWriteMultiplier: 1.25 },
          'claude-sonnet-5-5': { input: 2, output: 10, cacheReadMultiplier: 0.05, cacheWriteMultiplier: 1.25 }
        }
      },
      'p'
    );
    const priced = telemetry.parseTranscriptTree([sessionFile], { pricing });
    const c = priced.coordinator.usage;
    const expectedCoord = Math.round(((c.inputTokens * 4 + c.cacheWriteTokens * 5 + c.cacheReadTokens * 0.2 + c.outputTokens * 20) / 1e6) * 10000) / 10000;
    assert.equal(priced.coordinator.estimatedCostUsd, expectedCoord);
    assert.equal(priced.coordinator.newTokens, c.inputTokens + c.cacheWriteTokens + c.outputTokens);
    assert.equal(priced.coordinator.baselineContextTokens, priced.coordinator.contextPerStep[0]);
    for (const sub of priced.subagents) assert.equal(typeof sub.estimatedCostUsd, 'number');
    const sum = priced.coordinator.estimatedCostUsd + priced.subagents.reduce((t, x) => t + x.estimatedCostUsd, 0);
    assert.equal(priced.totals.estimatedCostUsd, Math.round(sum * 10000) / 10000);
    assert.equal(priced.totals.pricingAsOf, '2026-12-11');

    const opusOnly = telemetry.normalizePriceTable({ asOf: 'd', source: 's', currency: 'USD', models: { 'claude-opus-5-5': pricing.models['claude-opus-5-5'] } }, 'p');
    const partial = telemetry.parseTranscriptTree([sessionFile], { pricing: opusOnly });
    assert.equal(typeof partial.coordinator.estimatedCostUsd, 'number');
    assert.equal(partial.totals.estimatedCostUsd, null);
    assert.deepEqual(partial.totals.unpricedModels, ['claude-sonnet-5-5']);
  });

  it('keeps transcripts without a matching launch, labelled from their meta file', () => {
    const files = ['/x/agent-orph.jsonl'];
    const result = telemetry.matchClaudeSubagents([], files, { transcriptsResolved: true });
    assert.equal(result.runs.length, 1);
    assert.equal(result.runs[0].call.agentId, 'orph');
    assert.equal(result.runs[0].call.agentType, 'subagent');
  });

  it('resolves plugin-namespaced agent types to declared roles', () => {
    const { sessionFile } = writeSession();
    const observed = telemetry.parseTranscriptTree([sessionFile]);
    observed.subagents[0].agentType = 'bibman-orchestrator:worker-lite';
    const rec = telemetry.reconcileModels(telemetry.resolveDeclaredModels(REPO_ROOT, { preset: 'default' }), observed);
    assert.equal(rec.subagentInvocations[0].declaredModel, 'haiku');
  });
});

describe('Telemetry Offline Overhead — measured vs NOT_MEASURED', () => {
  it('counts a skill or agent once when the workspace is the source of the installed plugin', () => {
    const pluginOnly = telemetry.analyzeOfflineOverhead(makeTempDir(), { pluginDirs: [REPO_ROOT] });
    const both = telemetry.analyzeOfflineOverhead(REPO_ROOT, { pluginDirs: [REPO_ROOT] });
    assert.equal(both.summary.totalAllLayersTokens, pluginOnly.summary.totalAllLayersTokens);
    assert.equal(both.layers.L0_catalogFrontmatter.filesCount, pluginOnly.layers.L0_catalogFrontmatter.filesCount);

    // A copy of the plugin in another folder (the installed bundle next to its source) is the same plugin.
    const copy = makeTempDir();
    fs.cpSync(path.join(REPO_ROOT, 'src', 'skills'), path.join(copy, 'skills'), { recursive: true });
    fs.cpSync(path.join(REPO_ROOT, 'src', 'roles'), path.join(copy, 'agents'), { recursive: true });
    const sourceAndCopy = telemetry.analyzeOfflineOverhead(REPO_ROOT, { pluginDirs: [copy] });
    assert.equal(sourceAndCopy.layers.L0_catalogFrontmatter.filesCount, pluginOnly.layers.L0_catalogFrontmatter.filesCount);
    assert.equal(sourceAndCopy.layers.L3_subagentPrompts.filesCount, pluginOnly.layers.L3_subagentPrompts.filesCount);
    assert.ok(sourceAndCopy.layers.L1_skillBodies.items.every((i) => i.path.startsWith('plugin:')));
  });

  it('flags an empty workspace as not measured and measures an explicit plugin dir', () => {
    const ws = makeTempDir();
    const empty = telemetry.analyzeOfflineOverhead(ws);
    assert.equal(empty.measured, false);
    assert.equal(empty.summary.totalAllLayersTokens, 0);

    const withPlugin = telemetry.analyzeOfflineOverhead(ws, { pluginDirs: [REPO_ROOT] });
    assert.equal(withPlugin.measured, true);
    assert.ok(withPlugin.layers.L3_subagentPrompts.filesCount > 0);
    assert.ok(withPlugin.layers.L3_subagentPrompts.items.every((i) => i.path.startsWith('plugin:')));
  });

  it('CLI prints NOT_MEASURED without --plugin-dir and rejects a missing plugin dir', () => {
    const ws = makeTempDir();
    const res = runTelemetryCli(['tokens', '--workspace', ws]);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /NOT_MEASURED/);

    const withPlugin = runTelemetryCli(['tokens', '--workspace', ws, '--plugin-dir', REPO_ROOT]);
    assert.equal(withPlugin.status, 0);
    assert.doesNotMatch(withPlugin.stdout, /NOT_MEASURED/);
    assert.match(withPlugin.stdout, /L3 Subagent System Prompts/);

    const missing = runTelemetryCli(['tokens', '--workspace', ws, '--plugin-dir', path.join(ws, 'nope')]);
    assert.equal(missing.status, 2);
  });
});

describe('Telemetry modelSource from .agents/roles.json', () => {
  it('reports modelSource from roles.json and marks older files as unknown', () => {
    const ws = makeTempDir();
    fs.mkdirSync(path.join(ws, '.agents'));
    fs.writeFileSync(
      path.join(ws, '.agents', 'roles.json'),
      JSON.stringify({
        schemaVersion: '1.0',
        tiers: { highTier: 'inherit' },
        roles: {
          reviewer: { skill: 'orchestrator', tier: 'midTier', model: 'opus', modelSource: 'role', access: 'read-only-exec' },
          explorer: { skill: 'orchestrator', tier: 'readOnly', model: 'sonnet', access: 'read-only' }
        }
      })
    );
    const declared = telemetry.resolveDeclaredModels(ws);
    assert.equal(declared.roles.reviewer.modelSource, 'role');
    assert.equal(declared.roles.explorer.modelSource, 'unknown');
    const res = runTelemetryCli(['models', '--workspace', ws]);
    assert.equal(res.status, 0);
    assert.match(res.stdout, /reviewer \(orchestrator, midTier\): declared=opus \| modelSource=role/);
  });
});

describe('Telemetry Workflow Signals — activity, scope, engines, quality (ADR 003)', () => {
  const asst = (id, model, u, content) =>
    JSON.stringify({
      type: 'assistant',
      message: {
        id,
        model,
        usage: { input_tokens: u.input || 0, cache_read_input_tokens: u.cr || 0, cache_creation_input_tokens: u.cw || 0, output_tokens: u.out || 0 },
        content
      }
    });
  const tool = (id, name, input = {}) => ({ type: 'tool_use', id, name, input });
  const result = (toolUseId, { isError = false, agentId = null } = {}) =>
    JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, is_error: isError, content: 'x' }] },
      ...(agentId ? { toolUseResult: { status: 'async_launched', agentId } } : {})
    });

  it('classifies tool calls into activities, with shell commands split into git, engine and command', () => {
    assert.equal(telemetry.classifyToolCall('Agent'), 'delegation');
    assert.equal(telemetry.classifyToolCall('invoke_subagent'), 'delegation');
    assert.equal(telemetry.classifyToolCall('Edit'), 'edit');
    assert.equal(telemetry.classifyToolCall('Write', null, 'C:\\repo\\.bibman\\bundle-request.json'), 'engine', 'script inputs under .bibman/');
    assert.equal(telemetry.classifyToolCall('Write', null, 'src/.bibmanx/a.js'), 'edit');
    assert.equal(telemetry.classifyToolCall('replace_file_content'), 'edit');
    assert.equal(telemetry.classifyToolCall('Read'), 'read');
    assert.equal(telemetry.classifyToolCall('view_file'), 'read');
    assert.equal(telemetry.classifyToolCall('mcp__ccd_turn__update_plan'), 'bookkeeping');
    assert.equal(telemetry.classifyToolCall('Skill'), 'bookkeeping');
    assert.equal(telemetry.classifyToolCall('SubagentHandback'), 'answer');
    assert.equal(telemetry.classifyToolCall('mcp__other__thing'), 'other');
    assert.equal(telemetry.classifyToolCall('Bash', 'cd repo && git status'), 'git');
    assert.equal(telemetry.classifyToolCall('Bash', 'gh pr create --base develop'), 'git');
    assert.equal(telemetry.classifyToolCall('Bash', 'node skills/proofstack/scripts/gate.mjs verify --laws x.json'), 'engine');
    assert.equal(
      telemetry.classifyToolCall('Bash', 'P="C:/plugin"; node "$P/skills/security-audit/scripts/audit-scan.mjs" preflight --json 2>&1 | head -c 100'),
      'engine'
    );
    assert.equal(telemetry.classifyToolCall('Bash', 'node scripts/gate.mjs verify && npm test'), 'command');
    assert.equal(telemetry.classifyToolCall('run_command', 'npm test'), 'command');
    assert.equal(telemetry.classifyToolCall('Bash', 'legit --digit 1'), 'command', 'a word ending in "git" is not git');
  });

  it('attributes a step to its highest-priority activity, and a step without tools to answer', () => {
    assert.equal(telemetry.stepActivity([]), 'answer');
    assert.equal(telemetry.stepActivity(['read', 'edit']), 'edit');
    assert.equal(telemetry.stepActivity(['bookkeeping', 'delegation']), 'delegation');
    assert.equal(telemetry.stepActivity(['engine', 'command']), 'command');
    assert.deepEqual([...telemetry.STEP_ACTIVITIES], ['delegation', 'edit', 'git', 'command', 'engine', 'read', 'bookkeeping', 'other', 'answer']);
  });

  it('finds every zero-token script call in a command, with its subcommand', () => {
    assert.deepEqual(telemetry.engineCallsFromCommand('node a/gate.mjs init-laws --from-spec s.json && node b/gate.mjs verify'), [
      { script: 'gate.mjs', subcommand: 'init-laws' },
      { script: 'gate.mjs', subcommand: 'verify' }
    ]);
    assert.deepEqual(telemetry.engineCallsFromCommand('node "$P/scripts/doctor.mjs" --json'), [{ script: 'doctor.mjs', subcommand: null }]);
    assert.deepEqual(telemetry.engineCallsFromCommand('node build/build.mjs bundle'), []);
    assert.deepEqual(telemetry.engineCallsFromCommand('node skills/orchestrator/scripts/ship.mjs ship --spec .bibman/ship.json'), [
      { script: 'ship.mjs', subcommand: 'ship' }
    ]);
    assert.equal(telemetry.classifyToolCall('Bash', 'node skills/orchestrator/scripts/ship.mjs commit --spec .bibman/ship.json --json'), 'engine');
  });

  it('reads verdicts and findings from reviewer, verifier and Spanish-language reports', () => {
    assert.deepEqual(
      telemetry.parseRunOutcome('- **Verdict:** `CHANGES_REQUESTED`\n- `[High]` `a.js:1` — x\n- `[Low]` `b.js:2` — y\n- `[High]` `c.js:3` — z'),
      { verdict: 'CHANGES_REQUESTED', findings: { critical: 0, high: 2, medium: 0, low: 1 } }
    );
    assert.equal(telemetry.parseRunOutcome('## Veredicto: CHANGES REQUESTED').verdict, 'CHANGES_REQUESTED');
    assert.equal(telemetry.parseRunOutcome('Verdict: PASS').verdict, 'PASS');
    assert.equal(telemetry.parseRunOutcome('Status: DONE, all tests pass'), null);
    assert.equal(telemetry.parseRunOutcome(null), null);
  });

  it('parses activities, engine exit status, invoked skills and the hand-back report from a Claude Code transcript', () => {
    const raw = [
      JSON.stringify({ type: 'user', message: { role: 'user', content: '<command-name>/bibman-orchestrator:security-audit</command-name> src/' } }),
      asst('m1', 'claude-opus-5-5', { input: 10, cw: 100, out: 20 }, [tool('t1', 'Bash', { command: 'node s/audit-scan.mjs preflight --json' })]),
      result('t1'),
      asst('m2', 'claude-opus-5-5', { input: 5, cw: 50, out: 10 }, [tool('t2', 'Bash', { command: 'node s/gate.mjs verify --laws l.json' })]),
      result('t2', { isError: true }),
      asst('m3', 'claude-opus-5-5', { input: 1, out: 4 }, [tool('t3', 'Skill', { skill: 'bibman-orchestrator:telemetry' })]),
      asst('m4', 'claude-opus-5-5', { input: 1, out: 4 }, [tool('t4', 'Edit', { file_path: 'a.js' }), tool('t5', 'Read', {})]),
      asst('m5', 'claude-opus-5-5', { input: 1, out: 9 }, [tool('t6', 'SubagentHandback', { message: 'Verdict: APPROVE' })])
    ].join('\n');
    const parsed = telemetry.parseSingleTranscript(raw, 'session.jsonl');
    assert.deepEqual(parsed.activities.engine, { steps: 2, newTokens: 195 });
    assert.deepEqual(parsed.activities.edit, { steps: 1, newTokens: 5 });
    assert.deepEqual(parsed.activities.bookkeeping, { steps: 1, newTokens: 5 });
    assert.deepEqual(parsed.activities.answer, { steps: 1, newTokens: 10 });
    assert.deepEqual(parsed.engineCalls, [
      { script: 'audit-scan.mjs', subcommand: 'preflight', status: 'ok' },
      { script: 'gate.mjs', subcommand: 'verify', status: 'error' }
    ]);
    assert.deepEqual(parsed.skillsInvoked.sort(), ['security-audit', 'telemetry']);
    assert.equal(parsed.outcome.verdict, 'APPROVE');
  });

  function writeWorkflowSession({ fallback = false, withPreflight = true } = {}) {
    const dir = makeTempDir();
    const sessionFile = path.join(dir, 'sess.jsonl');
    const subDir = path.join(dir, 'sess', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const impl = fallback ? 'general-purpose' : 'bibman-orchestrator:implementer';
    fs.writeFileSync(
      sessionFile,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: '<command-name>/bibman-orchestrator:security-audit</command-name>' } }),
        asst('c1', 'claude-opus-5-5', { input: 10, cw: 100, out: 10 }, [
          ...(withPreflight ? [tool('e1', 'Bash', { command: 'node p/scripts/doctor.mjs --roles security-auditor --json && node s/audit-scan.mjs preflight' })] : []),
          tool('a1', 'Agent', { subagent_type: impl, description: 'WU-1 parser' })
        ]),
        ...(withPreflight ? [result('e1')] : []),
        result('a1', { agentId: 'aaa1' }),
        asst('c2', 'claude-opus-5-5', { input: 10, cw: 50, out: 10 }, [tool('a2', 'Agent', { subagent_type: 'bibman-orchestrator:reviewer', description: 'Review WU-1' })]),
        result('a2', { agentId: 'aaa2' }),
        asst('c3', 'claude-opus-5-5', { input: 10, cw: 50, out: 10 }, [tool('a3', 'Agent', { subagent_type: impl, description: 'Fix review findings' })]),
        result('a3', { agentId: 'aaa3' }),
        asst('c4', 'claude-opus-5-5', { input: 10, cw: 50, out: 10 }, [tool('a4', 'Agent', { subagent_type: 'bibman-orchestrator:reviewer', description: 'Re-review fix' })]),
        result('a4', { agentId: 'aaa4' }),
        asst('c5', 'claude-opus-5-5', { input: 10, cw: 20, out: 10 }, [tool('g1', 'Bash', { command: 'git commit -m x' }), tool('w1', 'Write', { file_path: 'x' })])
      ].join('\n')
    );
    const child = (id, text) =>
      fs.writeFileSync(path.join(subDir, `agent-${id}.jsonl`), asst(`s-${id}`, 'claude-sonnet-5-5', { input: 5, cw: 10, out: 5 }, [{ type: 'text', text }]));
    child('aaa1', 'Status: DONE');
    child('aaa2', '- **Verdict:** `CHANGES_REQUESTED`\n- `[High]` `a.js:3` — bug');
    child('aaa3', 'Status: DONE');
    child('aaa4', '- **Verdict:** `APPROVE`');
    return sessionFile;
  }

  it('reports scope warnings, engine calls against what the skill expects, and a launch timeline with fix rounds', () => {
    const declared = telemetry.resolveDeclaredModels(REPO_ROOT);
    const observed = telemetry.parseTranscriptTree([writeWorkflowSession()], { pricing: telemetry.loadPricing() });
    const wf = telemetry.analyzeWorkflow(declared, observed);
    assert.deepEqual(wf.workflowSkills, ['security-audit']);
    // c5 edits and runs git in one step: one step (edit), but two calls, so both are flagged.
    assert.deepEqual(wf.scopeWarnings.map((w) => [w.code, w.count]), [['COORDINATOR_EDITS', 1], ['COORDINATOR_GIT', 1]]);
    assert.equal(observed.coordinator.activities.edit.steps, 1);
    assert.deepEqual(wf.engines.expected, [
      { skill: 'security-audit', script: 'doctor.mjs', subcommand: null, observed: true },
      { skill: 'security-audit', script: 'audit-scan.mjs', subcommand: 'preflight', observed: true }
    ]);
    assert.deepEqual(wf.quality.timeline, [
      { kind: 'work', count: 1 },
      { kind: 'review', count: 1, verdict: 'CHANGES_REQUESTED' },
      { kind: 'fix', count: 1 },
      { kind: 'review', count: 1, verdict: 'APPROVE' }
    ]);
    assert.equal(wf.quality.fixRounds, 1);
    assert.equal(wf.quality.reviewLaunches, 2);
    assert.deepEqual(wf.quality.reviews[0].findings, { critical: 0, high: 1, medium: 0, low: 0 });
    assert.equal(wf.quality.acceptanceFirstPass, 'NOT_MEASURED');
  });

  it('flags general-purpose runs once per agent type and a missing expected engine call', () => {
    const declared = telemetry.resolveDeclaredModels(REPO_ROOT);
    const observed = telemetry.parseTranscriptTree([writeWorkflowSession({ fallback: true, withPreflight: false })], { pricing: telemetry.loadPricing() });
    const wf = telemetry.analyzeWorkflow(declared, observed);
    assert.deepEqual(
      wf.scopeWarnings.find((w) => w.code === 'UNDECLARED_AGENT_TYPE'),
      { code: 'UNDECLARED_AGENT_TYPE', run: 'general-purpose', count: 2, detail: 'not a declared role; it runs on whatever model it inherits' }
    );
    assert.deepEqual(wf.engines.expected.map((e) => e.observed), [false, false]);
  });

  it('counts a command run in the same step as a launch, which the per-step activity hides', () => {
    const dir = makeTempDir();
    const session = path.join(dir, 'mixed.jsonl');
    fs.writeFileSync(
      session,
      [
        JSON.stringify({ type: 'user', message: { role: 'user', content: '<command-name>/bibman-orchestrator:orchestrator</command-name>' } }),
        asst('x1', 'claude-opus-5-5', { input: 5, out: 5 }, [
          tool('b1', 'Bash', { command: 'node --test tests/a.test.mjs | tail -3; git status --porcelain' }),
          tool('b2', 'Agent', { subagent_type: 'bibman-orchestrator:reviewer', description: 'Review' })
        ])
      ].join('\n')
    );
    const observed = telemetry.parseTranscriptTree([session], { pricing: telemetry.loadPricing(), followSubagents: false });
    assert.equal(observed.coordinator.activities.delegation.steps, 1);
    assert.deepEqual({ ...observed.coordinator.toolCalls }, { git: 1, delegation: 1 });
    const wf = telemetry.analyzeWorkflow(telemetry.resolveDeclaredModels(REPO_ROOT), observed);
    assert.deepEqual(wf.scopeWarnings.map((w) => w.code), ['COORDINATOR_GIT']);
  });

  it('does not check scope when no workflow skill ran, and the CLI prints the section', () => {
    const dir = makeTempDir();
    const session = path.join(dir, 'plain.jsonl');
    fs.writeFileSync(session, asst('p1', 'claude-opus-5-5', { input: 1, out: 1 }, [tool('x', 'Edit', {})]));
    const wf = telemetry.analyzeWorkflow(telemetry.resolveDeclaredModels(REPO_ROOT), telemetry.parseTranscriptTree([session], { pricing: telemetry.loadPricing() }));
    assert.deepEqual(wf.scopeWarnings, []);

    const res = runTelemetryCli(['models', '--workspace', REPO_ROOT, '--transcript', writeWorkflowSession({ withPreflight: false })]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /### Workflow Signals/);
    assert.match(res.stdout, /coordinator: delegation=4 steps\/\d+ new \| edit=1 steps/);
    assert.match(res.stdout, /MISSING expected call for \/security-audit: doctor\.mjs/);
    assert.match(res.stdout, /MISSING expected call for \/security-audit: audit-scan\.mjs preflight/);
    assert.match(res.stdout, /launches: work -> review CHANGES_REQUESTED -> fix -> review APPROVE/);
    assert.match(res.stdout, /fix rounds=1/);
  });

  it('SEC-01: control characters in transcript labels cannot add or erase lines in the human report', () => {
    assert.equal(telemetry.sanitizeLabel('a\nb\r\u001b[2Kc\u0085'), 'a b  [2Kc ');
    const dir = makeTempDir();
    const session = path.join(dir, 'evil.jsonl');
    const subDir = path.join(dir, 'evil', 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    const forged = 'x]\n- High-Tier Coordinator: FORGED budget=WITHIN_BUDGET\r\u001b[2K';
    fs.writeFileSync(
      session,
      [asst('e1', 'claude-opus-5-5', { input: 1, out: 1 }, [tool('a1', 'Agent', { subagent_type: 'bibman-orchestrator:explorer', description: forged })]), result('a1', { agentId: 'ev1' })].join('\n')
    );
    fs.writeFileSync(path.join(subDir, 'agent-ev1.jsonl'), asst('s1', 'claude-sonnet-5-5', { input: 1, out: 1 }, []));
    const res = runTelemetryCli(['report', '--workspace', REPO_ROOT, '--transcript', session]);
    assert.equal(res.status, 0, res.stderr);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(res.stdout), 'no control characters except newlines');
    assert.equal(res.stdout.split('\n').filter((l) => l.startsWith('- High-Tier Coordinator:')).length, 1);
  });
});

describe('Telemetry Workflow Signals — hook-blocked calls and project reads (ADR 003 follow-up)', () => {
  const line = (obj) => JSON.stringify(obj);
  const asst = (id, content) =>
    line({ type: 'assistant', cwd: 'C:\\work\\repo', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 5, output_tokens: 5 }, content } });
  const tool = (id, name, input) => ({ type: 'tool_use', id, name, input });
  const denied = (id, name) =>
    line({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `PreToolUse:${name} hook error: Bibman orchestration: denied` }]
      }
    });
  const ok = (id) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

  it('tells project reads from plugin and .bibman/ reads', () => {
    assert.equal(telemetry.isProjectRead('C:\\work\\repo\\src\\a.js', 'C:\\work\\repo'), true);
    assert.equal(telemetry.isProjectRead('src/a.js', 'C:\\work\\repo'), true, 'relative paths are in the project');
    assert.equal(telemetry.isProjectRead(null, 'C:\\work\\repo'), true, 'Grep or Glob without a path searches the project');
    assert.equal(telemetry.isProjectRead('C:\\Users\\x\\AppData\\plugin_1\\skills\\orchestrator\\SKILL.md', 'C:\\work\\repo'), false);
    assert.equal(telemetry.isProjectRead('C:\\work\\repo\\.bibman\\reports\\WU-1.md', 'C:\\work\\repo'), false);
    assert.equal(telemetry.isProjectRead('C:\\work\\repo-other\\a.js', 'C:\\work\\repo'), false, 'a sibling folder is not the project');
  });

  it('counts calls denied by a hook apart from executed ones, and flags project reads', () => {
    const raw = [
      line({ type: 'user', message: { role: 'user', content: '<command-name>/bibman-orchestrator:orchestrator</command-name>' } }),
      asst('m1', [tool('r1', 'Read', { file_path: 'C:\\work\\repo\\CHANGELOG.md' }), tool('r2', 'Read', { file_path: 'C:\\plugin\\skills\\orchestrator\\references\\t.md' })]),
      ok('r1'),
      ok('r2'),
      asst('m2', [tool('e1', 'Edit', { file_path: 'CHANGELOG.md' })]),
      denied('e1', 'Edit'),
      asst('m3', [tool('a1', 'Agent', { subagent_type: 'general-purpose', description: 'Review' })]),
      denied('a1', 'Agent')
    ].join('\n');
    const parsed = telemetry.parseSingleTranscript(raw, 's.jsonl');
    assert.deepEqual({ ...parsed.blockedCalls }, { edit: 1, delegation: 1 });
    assert.equal(Object.hasOwn(parsed.toolCalls, 'edit'), false, 'a blocked edit is not an executed edit');
    assert.equal(parsed.projectReads, 1);
    assert.equal(parsed.subagentCalls[0].blockedByHook, true);

    const dir = makeTempDir();
    const file = path.join(dir, 's.jsonl');
    fs.writeFileSync(file, raw);
    const observed = telemetry.parseTranscriptTree([file], { pricing: telemetry.loadPricing(), followSubagents: false });
    const wf = telemetry.analyzeWorkflow(telemetry.resolveDeclaredModels(REPO_ROOT), observed);
    const codes = wf.scopeWarnings.map((w) => [w.code, w.count]);
    assert.deepEqual(codes, [['COORDINATOR_READS', 1], ['BLOCKED_BY_HOOK', 2]]);
    assert.match(wf.scopeWarnings[1].detail, /never executed \(edit 1, delegation 1\)/);
  });

  it('reports a launch denied by a hook as blocked-by-hook, not as a launch error', () => {
    const dir = makeTempDir();
    const file = path.join(dir, 's.jsonl');
    fs.mkdirSync(path.join(dir, 's', 'subagents'), { recursive: true });
    fs.writeFileSync(file, [asst('m1', [tool('a1', 'Agent', { subagent_type: 'general-purpose', description: 'Review' })]), denied('a1', 'Agent')].join('\n'));
    const observed = telemetry.parseTranscriptTree([file], { pricing: telemetry.loadPricing() });
    assert.deepEqual(observed.failedLaunches, [{ agentType: 'general-purpose', roleLabel: 'Review', reason: 'blocked-by-hook' }]);
  });
});

describe('Telemetry engine calls — only real runs, known subcommands, honest status (multi-wave run findings)', () => {
  it('counts a script only when a segment runs node on it, and keeps only known subcommands', () => {
    assert.deepEqual(telemetry.engineCallsFromCommand('git diff develop -- src/doctor/doctor.mjs'), []);
    assert.deepEqual(telemetry.engineCallsFromCommand('node --test tests/ship.test.mjs build/build.test.mjs'), []);
    assert.deepEqual(telemetry.engineCallsFromCommand("cat <<'EOF'\nrun ship.mjs commit later\nEOF"), []);
    assert.deepEqual(telemetry.engineCallsFromCommand('node src/doctor/doctor.mjs build/x.json'), [{ script: 'doctor.mjs', subcommand: null }]);
    assert.deepEqual(telemetry.engineCallsFromCommand('node s/ship.mjs --version'), [{ script: 'ship.mjs', subcommand: null }]);
    assert.deepEqual(telemetry.engineCallsFromCommand('node s/telemetry.mjs report --json'), [{ script: 'telemetry.mjs', subcommand: 'report' }]);
  });

  it('follows script paths kept in shell variables and blocks that start a segment', () => {
    const cmd = 'B="C:/plugin"; S="$B/skills/orchestrator/scripts/ship.mjs"\nnode "$S" commit --spec .bibman/ship.json > out.json; c=$?\n[ $c = 0 ] && { node "${S}" push --spec .bibman/ship.json; }';
    assert.deepEqual(telemetry.engineCallsFromCommand(cmd), [
      { script: 'ship.mjs', subcommand: 'commit' },
      { script: 'ship.mjs', subcommand: 'push' }
    ]);
  });

  it('gives an exit status only to a command that ran one script and nothing else', () => {
    const line = (o) => JSON.stringify(o);
    const asst = (id, cmd) => line({ type: 'assistant', message: { id, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: { command: cmd } }] } });
    const res = (id, isError) => line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${id}`, is_error: isError, content: 'x' }] } });
    const raw = [
      asst('a', 'node s/ship.mjs commit --spec x.json --json | head -5'),
      res('a', true),
      asst('b', 'node s/ship.mjs commit --spec x.json; node s/ship.mjs push --spec x.json; grep -c DONE out.json'),
      res('b', true)
    ].join('\n');
    const parsed = telemetry.parseSingleTranscript(raw, 's.jsonl');
    assert.deepEqual(parsed.engineCalls.map((c) => c.status), ['error', 'unknown', 'unknown']);
  });
});

describe('Telemetry quality — gate verify first attempt counts workers only (proofstack run finding)', () => {
  it('ignores the lawgiver verify run that fails before the code exists', () => {
    const observed = {
      coordinator: { skillsInvoked: ['proofstack'], toolCalls: {}, activities: {}, engineCalls: [], launches: [] },
      subagents: [
        { agentType: 'bibman-orchestrator:lawgiver', roleLabel: 'laws', engineCalls: [{ script: 'gate.mjs', subcommand: 'verify', status: 'error' }] },
        { agentType: 'bibman-orchestrator:worker-lite', roleLabel: 'impl', engineCalls: [
          { script: 'gate.mjs', subcommand: 'verify', status: 'ok' },
          { script: 'gate.mjs', subcommand: 'verify', status: 'error' }
        ] }
      ]
    };
    const wf = telemetry.analyzeWorkflow(telemetry.resolveDeclaredModels(REPO_ROOT), /** @type {any} */ (observed));
    assert.deepEqual(wf.quality.gateVerifyFirstAttempt, { runners: 1, passed: 1, unknown: 0 });
  });
});

describe('Telemetry — gate verdicts and prompt-size prices (live P2 findings)', () => {
  it('takes the outcome of gate.mjs verify from its verdict when the command hides the exit status', () => {
    const verify = { script: 'gate.mjs', subcommand: 'verify' };
    assert.equal(telemetry.engineOutputStatus(verify, '[proofstack] VERDICT=GATE_FAILED task=t\nEXIT=1'), 'error');
    assert.equal(telemetry.engineOutputStatus(verify, '{ "verdict": "ALL_LAWS_HOLD" }'), 'ok');
    assert.equal(telemetry.engineOutputStatus(verify, 'no verdict'), null);
    assert.equal(telemetry.engineOutputStatus({ script: 'gate.mjs', subcommand: 'init-laws' }, 'VERDICT=GATE_FAILED'), null);

    const push = { script: 'ship.mjs', subcommand: 'push' };
    assert.equal(telemetry.engineOutputStatus(push, '{ "schemaVersion": "1.0", "status": "REFUSED" }'), 'error');
    assert.equal(telemetry.engineOutputStatus(push, '{ "status": "DONE" }'), 'ok');
    const doctor = { script: 'doctor.mjs', subcommand: null };
    assert.equal(telemetry.engineOutputStatus(doctor, '{ "status": "CONFIG_ERROR" }'), 'error');
    assert.equal(telemetry.engineOutputStatus(doctor, '{ "status": "OK" }'), 'ok');
    assert.equal(telemetry.engineOutputStatus({ script: 'repo-map.mjs', subcommand: null }, '{ "status": "REFUSED" }'), null);

    const file = path.join(makeTempDir(), 's.jsonl');
    const cmd = 'cd /p && node s/gate.mjs verify --laws l.json; echo "EXIT=$?"';
    const use = (/** @type {string} */ id) => ({ type: 'assistant', message: { id: `m-${id}`, model: 'claude-haiku-5-5', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'tool_use', id, name: 'Bash', input: { command: cmd } }] } });
    const result = (/** @type {string} */ id, /** @type {string} */ content) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
    fs.writeFileSync(file, [use('a'), result('a', 'VERDICT=GATE_FAILED\nEXIT=1'), use('b'), result('b', 'VERDICT=ALL_LAWS_HOLD\nEXIT=0')].map((o) => JSON.stringify(o)).join('\n'));
    const observed = telemetry.parseTranscriptTree([file], {});
    assert.deepEqual(observed.coordinator.engineCalls.map((/** @type {any} */ c) => c.status), ['error', 'ok']);
  });

  it('reads Antigravity reports sent before a closing sentence, and script results a longer command hides', () => {
    const file = path.join(makeTempDir(), 'transcript.jsonl');
    let n = 0;
    const plan = (/** @type {object} */ extra) => ({ step_index: n++, type: 'PLANNER_RESPONSE', model: 'gemini-x', input_tokens: 1, output_tokens: 1, ...extra });
    const run = (/** @type {string} */ cmd) => plan({ tool_calls: [{ name: 'run_command', args: { CommandLine: JSON.stringify(cmd) } }] });
    const out = (/** @type {string} */ content) => ({ step_index: n++, type: 'GENERIC', status: 'DONE', content });
    const report = JSON.stringify('- **Verdict:** `CHANGES_REQUESTED`\n- `[High]` a\n- `[High]` b').slice(0, -1);
    const lines = [
      run('Push-Location p; node s/ship.mjs push --spec x.json --json; Pop-Location'),
      out('Command exited with code 0.\n{ "status": "REFUSED" }'),
      run('Set-Location p; node s/gate.mjs verify --laws l.json; Write-Output "EXIT=$LASTEXITCODE"'),
      out('Command exited with code 0.\nVERDICT=GATE_FAILED task=t'),
      plan({ tool_calls: [{ name: 'send_message', args: { Message: `${report}\n<truncated 1274 bytes>` } }] }),
      out('Message sent.'),
      plan({ content: 'Review finished and sent (`CHANGES_REQUESTED`).' })
    ];
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
    const run1 = telemetry.parseSingleTranscript(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(run1.engineCalls.map((/** @type {any} */ c) => [c.script, c.status]), [['ship.mjs', 'error'], ['gate.mjs', 'error']]);
    const outcome = /** @type {any} */ (run1).outcome;
    assert.equal(outcome.verdict, 'CHANGES_REQUESTED');
    assert.equal(outcome.findings.high, 2);
    assert.equal(telemetry.parseRunOutcome('**Gate Verdict:** `ALL_LAWS_HOLD`\nAttempt 1:\n[proofstack] VERDICT=GATE_FAILED task=t')?.verdict, 'ALL_LAWS_HOLD');
    assert.equal(telemetry.parseRunOutcome('[proofstack] VERDICT=GATE_FAILED task=t')?.verdict, 'GATE_FAILED');
  });

  it('applies a price with maxPromptTokens only up to that prompt size', () => {
    const pricing = telemetry.normalizePriceTable({ asOf: 'd', source: 's', currency: 'USD', models: { h: { input: 0.1, output: 0.5, cacheReadMultiplier: 0.1, cacheWriteMultiplier: 1.25, maxPromptTokens: 100000 } } }, 'p');
    const usage = { inputTokens: 1000000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, thinkingTokens: 0, totalTokens: 1000000 };
    assert.equal(telemetry.runCostFields({ usage, usageByModel: { h: usage }, contextPerStep: [90000, 100000] }, pricing).estimatedCostUsd, 0.1);
    for (const contextPerStep of [[90000, 100001], []]) {
      const run = telemetry.runCostFields({ usage, usageByModel: { h: usage }, contextPerStep }, pricing);
      assert.deepEqual([run.estimatedCostUsd, run.unpricedModels], [null, ['h']]);
    }
  });
});

describe('Telemetry quality — findings written as severity bullets (combined run finding)', () => {
  it('counts bullets that open with a severity, in English or Spanish, besides [Tag] findings', () => {
    const text = [
      '**Veredicto:** PASS',
      '- **Medio:** en build.test.mjs la aserción nunca puede fallar.',
      '- **Bajo:** los tests de unknown dependen de os.tmpdir().',
      '- Low: an extra option.',
      '- `[High]` `a.js:1` — tagged finding',
      '- **Low findings, left as follow-ups:**',
      'Medium risk overall, not a bullet'
    ].join('\n');
    assert.deepEqual(telemetry.parseRunOutcome(text).findings, { critical: 0, high: 1, medium: 1, low: 2 });
  });
});

describe('Telemetry Antigravity workflow signals (live matrix findings)', () => {
  it('detects skills, hook-blocked calls/launches without shifting transcripts, Path edits, PowerShell engine exit codes and send_message verdicts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bibman-agy-wf-'));
    try {
      const parentId = '11111111-1111-1111-1111-111111111111';
      const childId = '22222222-2222-2222-2222-222222222222';
      const parentDir = path.join(tmp, parentId, '.system_generated', 'logs');
      const childDir = path.join(tmp, childId, '.system_generated', 'logs');
      fs.mkdirSync(parentDir, { recursive: true });
      fs.mkdirSync(childDir, { recursive: true });

      const parentPath = path.join(parentDir, 'transcript.jsonl');
      const childPath = path.join(childDir, 'transcript.jsonl');

      fs.writeFileSync(
        parentPath,
        [
          JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>\n/orchestrator --approved test\n</USER_REQUEST>' }),
          JSON.stringify({
            step_index: 1,
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-pro',
            input_tokens: 1000,
            output_tokens: 100,
            tool_calls: [
              { name: 'run_command', args: { CommandLine: '"Set-Location \\"/proj\\"; node \\"/p/scripts/doctor.mjs\\" --roles implementer --json"' } },
              { name: 'write_file', args: { Path: '"/proj/.bibman/plan.md"' } }
            ]
          }),
          JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'Command exited with code 0.\n{"status":"OK"}' }),
          JSON.stringify({ step_index: 3, type: 'GENERIC', content: 'Created file.' }),
          JSON.stringify({
            step_index: 4,
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-pro',
            input_tokens: 800,
            output_tokens: 80,
            tool_calls: [
              { name: 'edit_file', args: { Path: '"/proj/src/a.mjs"' } },
              { name: 'invoke_subagent', args: { TypeName: '"verifier"', Role: '"blocked"', Model: '"flash_lite"' } }
            ]
          }),
          JSON.stringify({ step_index: 5, type: 'GENERIC', content: 'Encountered error in step execution: tool call denied by pre-tool hook: coordinator does not edit.' }),
          JSON.stringify({ step_index: 6, type: 'GENERIC', content: 'Encountered error in step execution: tool call denied by pre-tool hook: verifier was not declared.' }),
          JSON.stringify({
            step_index: 7,
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-pro',
            input_tokens: 900,
            output_tokens: 90,
            tool_calls: [
              { name: 'invoke_subagent', args: { TypeName: '"reviewer"', Role: '"Review"', Model: '"flash"' } },
              { name: 'run_command', args: { CommandLine: '"node \\"/p/skills/orchestrator/scripts/ship.mjs\\" branch --spec .bibman/ship.json"' } }
            ]
          }),
          JSON.stringify({ step_index: 8, type: 'GENERIC', content: `Created the following subagent:\n{"conversationId": "${childId}"}` }),
          JSON.stringify({ step_index: 9, type: 'GENERIC', content: 'Command exited with code 0.' })
        ].join('\n') + '\n',
        'utf8'
      );

      fs.writeFileSync(
        childPath,
        [
          JSON.stringify({
            step_index: 0,
            type: 'PLANNER_RESPONSE',
            model: 'gemini-2.5-flash',
            input_tokens: 500,
            output_tokens: 60,
            tool_calls: [
              { name: 'send_message', args: { Recipient: `"${parentId}"`, Message: '"## Review\n- **Verdict:** APPROVE\n- Findings: None"' } }
            ]
          }),
          JSON.stringify({ step_index: 1, type: 'GENERIC', content: 'Message sent.' })
        ].join('\n') + '\n',
        'utf8'
      );

      const observed = telemetry.parseTranscriptTree([parentPath], { followSubagents: true });
      assert.deepEqual(observed.coordinator.skillsInvoked, ['orchestrator']);
      assert.equal(observed.coordinator.toolCalls.edit || 0, 0, '.bibman write is engine and denied edit is blocked, not executed');
      assert.equal(observed.coordinator.blockedCalls.edit, 1);
      assert.equal(observed.coordinator.blockedCalls.delegation, 1);
      assert.deepEqual(observed.failedLaunches, [{ agentType: 'verifier', roleLabel: 'blocked', reason: 'blocked-by-hook' }]);
      assert.equal(observed.subagents.length, 1);
      assert.equal(observed.subagents[0].agentType, 'reviewer');
      assert.deepEqual(observed.subagents[0].observedModels, ['gemini-2.5-flash']);
      assert.equal(observed.subagents[0].outcome.verdict, 'APPROVE');
      assert.deepEqual(
        observed.coordinator.engineCalls.map((c) => `${c.script}${c.subcommand ? ' ' + c.subcommand : ''}:${c.status}`),
        ['doctor.mjs:ok', 'ship.mjs branch:ok']
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
