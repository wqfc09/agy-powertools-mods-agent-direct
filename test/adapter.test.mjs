import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const MOD_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ADAPTER_PATH = fileURLToPath(new URL('../adapter.mjs', import.meta.url));

function makeMockCodex(dir) {
  const p = join(dir, 'codex');
  writeFileSync(p, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('codex-cli 0.178.0\\n'); process.exit(0); }
const traceFile = process.env.MOCK_CODEX_TRACE || '';
const record = obj => {
  if (!traceFile) return;
  fs.appendFileSync(traceFile, JSON.stringify(obj) + '\\n', 'utf8');
};
record({ event: 'spawn', args, CODEX_HOME: process.env.CODEX_HOME || '', CODEX_SQLITE_HOME: process.env.CODEX_SQLITE_HOME || '' });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let rootTid = 'thr_root_1';
let turnId = 'turn_1';
let steered = '';
let createAttempts = 0;
let sectionMoveAttempts = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') { send({ id: msg.id, result: { serverInfo: { name: 'mock' } } }); return; }
  if (msg.method === 'initialized') return;
  if (msg.method === 'model/list') {
    send({ id: msg.id, result: { data: [{ model: 'gpt-6-luna', displayName: 'GPT-6 Luna', isDefault: true, inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] }] } });
    return;
  }
  if (msg.method === 'config/read') { send({ id: msg.id, result: { config: { model: 'gpt-6-luna', model_reasoning_effort: 'low' } } }); return; }
  if (msg.method === 'project/list') {
    record({ event: 'project_list', cursor: msg.params?.cursor || null });
    if (process.env.MOCK_CODEX_NO_PROJECTS === '1') {
      send({ id: msg.id, error: { code: -32601, message: 'Method not found: project/list' } });
      return;
    }
    if (process.env.MOCK_CODEX_PROJECT_EXISTS === '1') {
      if (!msg.params?.cursor && process.env.MOCK_CODEX_PROJECT_PAGINATE === '1') {
        send({ id: msg.id, result: { data: [{ id: 'proj_other', name: 'Other', roots: [] }], nextCursor: 'page2' } });
        return;
      }
      send({ id: msg.id, result: { data: [{ id: 'proj_agy_existing', name: 'AGY-Powertools', roots: [] }], nextCursor: null } });
      return;
    }
    send({ id: msg.id, result: { data: [{ id: 'proj_other', name: 'Other', roots: [] }], nextCursor: null } });
    return;
  }
  if (msg.method === 'project/create') {
    createAttempts += 1;
    record({ event: 'project_create', name: msg.params?.name, roots: msg.params?.roots, idempotencyKey: msg.params?.idempotencyKey });
    if (process.env.MOCK_CODEX_DELETED_IDEMPOTENCY === '1' && createAttempts === 1) {
      send({ id: msg.id, error: { code: -32602, message: 'idempotency key refers to deleted project' } });
      return;
    }
    send({ id: msg.id, result: { project: { id: 'proj_agy_created', name: msg.params?.name, roots: msg.params?.roots || [] } } });
    return;
  }
  if (msg.method === 'thread/metadata/update') {
    record({ event: 'thread_metadata_update', threadId: msg.params?.threadId, projectId: msg.params?.projectId });
    setTimeout(() => send({ id: msg.id, result: {} }), 40);
    return;
  }
  if (msg.method === 'threadSection/list') {
    record({ event: 'section_list' });
    send({ id: msg.id, result: { sections: [{ id: 'sec_pinned', name: 'Pinned' }] } });
    return;
  }
  if (msg.method === 'threadSection/create') {
    record({ event: 'section_create', name: msg.params?.name });
    send({ id: msg.id, result: { section: { id: 'sec_agy_1', name: msg.params?.name } } });
    return;
  }
  if (msg.method === 'thread/section/move') {
    sectionMoveAttempts += 1;
    record({ event: 'section_move', threadId: msg.params?.threadId, sectionId: msg.params?.sectionId, attempt: sectionMoveAttempts });
    if (process.env.MOCK_CODEX_SECTION_RETRY === '1' && sectionMoveAttempts === 1) {
      send({ id: msg.id, error: { code: -32603, message: 'database is locked' } });
      return;
    }
    setTimeout(() => send({ id: msg.id, result: {} }), 40);
    return;
  }
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    record({ event: msg.method, projectId: msg.params?.projectId || null, cwd: msg.params?.cwd || '' });
    if (msg.params?.threadId) rootTid = msg.params.threadId;
    const threadProjectId = msg.method === 'thread/resume'
      ? (process.env.MOCK_CODEX_RESUME_PROJECT_ID || null)
      : (msg.params?.projectId || null);
    send({ id: msg.id, result: { thread: { id: rootTid, model: 'gpt-6-luna', projectId: threadProjectId } } });
    return;
  }
  if (msg.method === 'turn/start') {
    record({ event: 'turn_start', input: msg.params?.input || [] });
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: rootTid, turn: { id: turnId } } });
    // Emit nested grandchild agent activity + child thread events (including lastUsage, shell command, non-streamed text, and level-3 child)
    send({ method: 'item/started', params: { threadId: rootTid, item: { type: 'collabAgentToolCall', id: 'col_1', tool: 'spawnAgent', receiverThreadIds: ['thr_child_9'], model: 'gpt-6-luna', reasoningEffort: 'low', prompt: 'Inspect child', agentsStates: { thr_child_9: { status: 'running' } } } } });
    send({ method: 'thread/started', params: { threadId: 'thr_child_9', thread: { id: 'thr_child_9', model: 'gpt-6-luna', source: { subAgent: { thread_spawn: { agent_nickname: 'Hooke', agent_role: 'explorer', agent_path: '/root/a' } } } } } });
    send({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_child_9', delta: 'child ' } });
    send({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_child_9', delta: 'reason' } });
    send({ method: 'item/started', params: { threadId: 'thr_child_9', item: { type: 'commandExecution', id: 'cmd_c1', command: 'rg -n TODO src/' } } });
    send({ method: 'item/completed', params: { threadId: 'thr_child_9', item: { type: 'commandExecution', id: 'cmd_c1', command: 'rg -n TODO src/', exitCode: 0, aggregatedOutput: 'ok' } } });
    send({ method: 'item/started', params: { threadId: 'thr_child_9', item: { type: 'collabAgentToolCall', id: 'col_l3', tool: 'spawnAgent', receiverThreadIds: ['thr_leaf_3'], model: 'gpt-6-luna', agentsStates: { thr_leaf_3: { status: 'completed', message: 'leaf ok' } } } } });
    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'thr_child_9', tokenUsage: { total: { inputTokens: 800, outputTokens: 50, cachedInputTokens: 200, totalTokens: 850 }, last: { inputTokens: 320, outputTokens: 25, cachedInputTokens: 120, totalTokens: 345 }, modelContextWindow: 380000 } } });
    send({ method: 'item/started', params: { threadId: 'thr_child_9', item: { type: 'agentMessage', id: 'cmsg_1' } } });
    send({ method: 'item/agentMessage/delta', params: { threadId: 'thr_child_9', delta: 'Child part 1' } });
    send({ method: 'item/completed', params: { threadId: 'thr_child_9', item: { type: 'agentMessage', id: 'cmsg_1', text: 'Child part 1' } } });
    send({ method: 'item/started', params: { threadId: 'thr_child_9', item: { type: 'agentMessage', id: 'cmsg_2' } } });
    send({ method: 'item/completed', params: { threadId: 'thr_child_9', item: { type: 'agentMessage', id: 'cmsg_2', text: 'Child part 2' } } });
    send({ method: 'turn/completed', params: { threadId: 'thr_child_9', turn: { id: 'cturn_1', status: 'completed' } } });
    send({ method: 'item/completed', params: { threadId: rootTid, item: { type: 'collabAgentToolCall', id: 'col_1', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['thr_child_9'], agentsStates: { thr_child_9: { status: 'completed' } } } } });
    send({ method: 'item/started', params: { threadId: rootTid, item: { type: 'fileChange', id: 'fc_1', changes: [{ path: 'src/demo.js' }] } } });
    send({ method: 'item/completed', params: { threadId: rootTid, item: { type: 'fileChange', id: 'fc_1', status: 'completed', changes: [{ path: 'src/demo.js', diff: '+const a = 1;\\n' }] } } });
    send({ method: 'thread/tokenUsage/updated', params: { threadId: rootTid, tokenUsage: { total: { inputTokens: 2400, outputTokens: 120, cachedInputTokens: 1000, totalTokens: 2520 }, last: { inputTokens: 1200, outputTokens: 60, cachedInputTokens: 600, totalTokens: 1260 }, modelContextWindow: 380000 } } });
    if (process.env.MOCK_CODEX_AUTO_FINISH === '1') {
      send({ method: 'item/agentMessage/delta', params: { threadId: rootTid, delta: 'root-only-reply' } });
      send({ method: 'turn/completed', params: { threadId: rootTid, turn: { id: turnId, status: 'completed' } } });
    }
    return;
  }
  if (msg.method === 'turn/steer') {
    steered = msg.params?.input?.[0]?.text || '';
    send({ id: msg.id, result: { ok: true } });
    send({ method: 'item/agentMessage/delta', params: { threadId: rootTid, delta: 'root:' + steered } });
    send({ method: 'turn/completed', params: { threadId: rootTid, turn: { id: turnId, status: 'completed' } } });
    return;
  }
  if (msg.method === 'thread/archive' || msg.method === 'thread/delete' || msg.method === 'threadSection/delete' || msg.method === 'project/delete') {
    record({ event: msg.method, threadId: msg.params?.threadId || '', sectionId: msg.params?.sectionId || '', projectId: msg.params?.projectId || '' });
    if (msg.method === 'thread/delete' && process.env.MOCK_CODEX_NO_DELETE === '1') {
      send({ id: msg.id, error: { code: -32601, message: 'Method not found: thread/delete' } });
      return;
    }
    send({ id: msg.id, result: { ok: true } });
  }
});
`, 'utf8');
  chmodSync(p, 0o755);
  return p;
}

function makeMockPi(dir) {
  const p = join(dir, 'fake-pi.mjs');
  writeFileSync(p, `
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import readline from 'node:readline';
const args = process.argv.slice(2);
if (args[0] === '--version') { process.stdout.write('1.10.0\\n'); process.exit(0); }
const sDirIdx = args.indexOf('--session-dir');
const sDir = sDirIdx >= 0 ? args[sDirIdx + 1] : '';
const sessionFile = sDir ? join(sDir, '2026-12-17_rpc.jsonl') : '';
if (sDir && !existsSync(sDir)) mkdirSync(sDir, { recursive: true });
if (sessionFile) writeFileSync(sessionFile, '{"turn":1}\\n', 'utf8');
const traceFile = process.env.MOCK_PI_TRACE || '';
const record = obj => {
  if (!traceFile) return;
  writeFileSync(traceFile, JSON.stringify(obj) + '\\n', { encoding: 'utf8', flag: 'a' });
};
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === 'get_available_models') {
    send({ id: msg.id, type: 'response', command: 'get_available_models', success: true, data: { models: [{ id: 'glm-5.3-flash', name: 'GLM 5.3 Flash', contextWindow: 1048576, input: ['text', 'image'] }] } });
    return;
  }
  if (msg.type === 'get_state') {
    send({ id: msg.id, type: 'response', command: 'get_state', success: true, data: { sessionFile, sessionId: 'pi_s1', model: { id: 'glm-5.3-flash', contextWindow: 1048576 } } });
    return;
  }
  if (msg.type === 'prompt') {
    record({ event: 'prompt', message: msg.message, images: msg.images || [] });
    send({ id: msg.id, type: 'response', command: 'prompt', success: true });
    send({ type: 'message_start' });
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'alpha ' } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'beta' } });
    if (process.env.MOCK_PI_MULTI_MSG === '1') {
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'step-one' } });
      send({ type: 'message_end', message: { text: 'step-one', usage: { input: 200, cacheRead: 800, output: 50 } } });
      send({ type: 'message_start' });
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'step-two' } });
      send({ type: 'message_end', message: { text: 'step-two', usage: { input: 100, cacheRead: 1100, output: 40 } } });
    } else {
      send({ type: 'message_end', message: { usage: { input: 200, cacheRead: 800, output: 50 } } });
      send({ type: 'message_start' });
      send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'pi-ok' } });
      send({ type: 'message_end', message: { text: 'pi-ok', usage: { input: 100, cacheRead: 1100, output: 40 } } });
    }
    send({ type: 'agent_settled' });
  }
});
`, 'utf8');
  return p;
}

function runOnce(action, payload, env, { keepStdinOpen = false } = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, [ADAPTER_PATH, action], {
      env: { ...process.env, ...env },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', d => { out += d; });
    child.stderr.setEncoding('utf8').on('data', d => { err += d; });
    child.on('error', rejectRun);
    child.on('close', code => resolveRun({ code, out, err }));
    const line = JSON.stringify(payload) + '\n';
    if (keepStdinOpen) {
      child.stdin.write(line, 'utf8');
    } else {
      child.stdin.end(line, 'utf8');
    }
  });
}

test('probe aggregates codex/* and pi/* models in parallel under one adapter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-probe-'));
  try {
    const codexBin = makeMockCodex(dir);
    const piBin = makeMockPi(dir);
    const res = await runOnce('probe', { protocolVersion: 1, action: 'probe' }, { CODEX_BIN: codexBin, PI_CLI_BIN: piBin });
    assert.equal(res.code, 0, res.err);
    const data = JSON.parse(res.out.trim());
    assert.equal(data.available, true);
    assert.equal(data.defaultModel, 'codex/gpt-6-luna');
    assert.ok(data.models.some(m => m.model === 'codex/gpt-6-luna'));
    assert.ok(data.models.some(m => m.model === 'pi/default'));
    assert.ok(data.models.some(m => m.model === 'pi/glm-5.3-flash'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex/* driver creates AGY-Powertools project with empty roots, passes projectId to thread/start, forwards child lastUsage/shell summary/level-3 parentChildId, and steers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-codex-'));
  const traceFile = join(dir, 'trace.jsonl');
  const customHome = join(dir, 'isolated-codex');
  try {
    const codexBin = makeMockCodex(dir);
    const child = spawn(process.execPath, [ADAPTER_PATH, 'run'], {
      env: { ...process.env, CODEX_BIN: codexBin, MOCK_CODEX_TRACE: traceFile, AGY_CODEX_HOME: customHome },
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe']
    });
    const events = [];
    let buf = '';
    let steered = false;
    const code = await new Promise((resolveDone, rejectDone) => {
      child.stdout.setEncoding('utf8').on('data', chunk => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const evt = JSON.parse(line);
          events.push(evt);
          if (!steered && evt.type === 'child_agent' && evt.childId === 'thr_child_9' && evt.status === 'completed') {
            steered = true;
            child.stdin.write(JSON.stringify({ type: 'steer', id: 's1', source: 'parent', message: 'wrap up' }) + '\n');
          }
        }
      });
      child.on('error', rejectDone);
      child.on('close', resolveDone);
      child.stdin.write(JSON.stringify({
        protocolVersion: 1,
        action: 'run',
        prompt: 'Check nested',
        cwd: dir,
        permission: 'read-only',
        model: 'codex/gpt-6-luna',
        steering: true,
        nestedAgents: true
      }) + '\n');
    });

    assert.equal(code, 0);
    const childMeta = events.find(e => e.type === 'child_agent' && e.nickname === 'Hooke');
    assert.ok(childMeta);
    assert.equal(childMeta.childId, 'thr_child_9');
    const level3Meta = events.find(e => e.type === 'child_agent' && e.childId === 'thr_leaf_3');
    assert.equal(level3Meta?.parentChildId, 'thr_child_9');
    const childThink = events.find(e => e.type === 'thinking' && e.childId === 'thr_child_9');
    assert.equal(childThink?.text, 'child reason');
    const childShellStart = events.find(e => e.type === 'tool_start' && e.childId === 'thr_child_9' && e.name === 'shell');
    assert.equal(childShellStart?.summary, 'rg -n TODO src/');
    const childUsage = events.find(e => e.type === 'usage' && e.childId === 'thr_child_9');
    assert.equal(childUsage?.totalTokens, 850);
    assert.equal(childUsage?.lastUsage?.inputTokens, 320);
    assert.equal(childUsage?.lastUsage?.cachedInputTokens, 120);
    const childText = events.filter(e => e.type === 'delta' && e.childId === 'thr_child_9').map(e => e.text).join('');
    assert.equal(childText, 'Child part 1\n\nChild part 2');
    const rootUsage = events.find(e => e.type === 'usage' && !e.childId);
    assert.equal(rootUsage?.lastUsage?.inputTokens, 1200);
    const done = events.find(e => e.type === 'done');
    assert.equal(done?.sessionId, 'codex:thr_root_1');
    assert.equal(done?.model, 'codex/gpt-6-luna');
    assert.equal(done?.resumeCommand, 'codex resume thr_root_1');
    assert.equal(done?.text, 'root:[Parent Guidance] wrap up');
    assert.equal(done?.lastUsage?.inputTokens, 1200);

    const traces = readFileSync(traceFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const spawnTrace = traces.find(t => t.event === 'spawn');
    assert.ok(spawnTrace.args.includes('features.memories=false'));
    assert.ok(spawnTrace.args.includes('history.persistence="none"'));
    assert.ok(spawnTrace.args.includes('notify=[]'));
    assert.equal(spawnTrace.CODEX_HOME, customHome);
    assert.equal(spawnTrace.CODEX_SQLITE_HOME, customHome);
    const createTrace = traces.find(t => t.event === 'project_create');
    assert.equal(createTrace?.name, 'AGY-Powertools');
    assert.deepEqual(createTrace?.roots, []);
    const startTrace = traces.find(t => t.event === 'thread/start');
    assert.equal(startTrace?.projectId, 'proj_agy_created');
    assert.equal(traces.some(t => t.event === 'section_list'), false, 'section grouping is disabled by default');
    assert.equal(traces.some(t => t.event === 'thread/archive'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex/* project lookup paginates, recovers from deleted idempotencyKey, backfills on resume, and degrades gracefully on older CLIs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-proj-'));
  try {
    const codexBin = makeMockCodex(dir);

    // 1. Existing project found on page 2 -> no project/create called
    const t1 = join(dir, 't1.jsonl');
    const r1 = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Find existing project',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, {
      CODEX_BIN: codexBin,
      MOCK_CODEX_TRACE: t1,
      MOCK_CODEX_AUTO_FINISH: '1',
      MOCK_CODEX_PROJECT_EXISTS: '1',
      MOCK_CODEX_PROJECT_PAGINATE: '1'
    });
    assert.equal(r1.code, 0, r1.err);
    const tr1 = readFileSync(t1, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(tr1.filter(t => t.event === 'project_list').length, 2);
    assert.equal(tr1.some(t => t.event === 'project_create'), false);
    assert.equal(tr1.find(t => t.event === 'thread/start')?.projectId, 'proj_agy_existing');

    // 2. Deleted project idempotencyKey -> retries with fresh UUID
    const t2 = join(dir, 't2.jsonl');
    const r2 = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Recreate deleted project',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, {
      CODEX_BIN: codexBin,
      MOCK_CODEX_TRACE: t2,
      MOCK_CODEX_AUTO_FINISH: '1',
      MOCK_CODEX_DELETED_IDEMPOTENCY: '1'
    });
    assert.equal(r2.code, 0, r2.err);
    const tr2 = readFileSync(t2, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const creates = tr2.filter(t => t.event === 'project_create');
    assert.equal(creates.length, 2);
    assert.notEqual(creates[0].idempotencyKey, creates[1].idempotencyKey);
    assert.equal(tr2.find(t => t.event === 'thread/start')?.projectId, 'proj_agy_created');

    // 3. Resume legacy thread with null projectId -> backfills via thread/metadata/update before exit
    const t3 = join(dir, 't3.jsonl');
    const r3 = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Resume legacy thread',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna',
      sessionId: 'codex:thr_legacy_1'
    }, {
      CODEX_BIN: codexBin,
      MOCK_CODEX_TRACE: t3,
      MOCK_CODEX_AUTO_FINISH: '1',
      MOCK_CODEX_PROJECT_EXISTS: '1'
    });
    assert.equal(r3.code, 0, r3.err);
    const tr3 = readFileSync(t3, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.ok(tr3.some(t => t.event === 'thread_metadata_update' && t.threadId === 'thr_legacy_1' && t.projectId === 'proj_agy_existing'));

    // 4. Older Codex CLI returning -32601 on project/list -> still succeeds without projectId
    const t4 = join(dir, 't4.jsonl');
    const r4 = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Legacy CLI',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, {
      CODEX_BIN: codexBin,
      MOCK_CODEX_TRACE: t4,
      MOCK_CODEX_AUTO_FINISH: '1',
      MOCK_CODEX_NO_PROJECTS: '1'
    });
    assert.equal(r4.code, 0, r4.err);
    const tr4 = readFileSync(t4, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(tr4.find(t => t.event === 'thread/start')?.projectId, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex/* driver suppresses childId events and degrades collabAgentToolCall cleanly on stock hosts without nestedAgents', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-stock-host-'));
  try {
    const codexBin = makeMockCodex(dir);
    const run = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Stock upstream host run',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, { CODEX_BIN: codexBin, MOCK_CODEX_AUTO_FINISH: '1' });

    assert.equal(run.code, 0, run.err);
    const events = run.out.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(events.some(e => e.type === 'child_agent'), false, 'must not emit child_agent without host negotiation');
    assert.equal(events.some(e => Boolean(e.childId)), false, 'must not leak childId-scoped events into stock hosts');
    const toolStart = events.find(e => e.type === 'tool_start' && e.name === 'spawnAgent');
    const toolEnd = events.find(e => e.type === 'tool_end' && e.name === 'spawnAgent');
    assert.ok(toolStart, 'collabAgentToolCall should degrade into a parent tool_start step');
    assert.equal(toolEnd?.ok, true, 'collabAgentToolCall should degrade into a parent tool_end step');
    const editToolEnd = events.find(e => e.type === 'tool_end' && e.name === 'edit_file');
    assert.equal(editToolEnd?.ok, true, 'fileChange should map to edit_file for native workgroup summaries');
    assert.equal(editToolEnd?.added, 1);
    const allDeltaText = events.filter(e => e.type === 'delta').map(e => e.text).join('');
    assert.equal(allDeltaText, 'root-only-reply');
    const done = events.find(e => e.type === 'done');
    assert.equal(done?.text, 'root-only-reply');
    assert.equal(done?.lastUsage?.inputTokens, 1200);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pi/* driver preserves multi-message text and default unified delete calls thread/delete directly without archiving', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-pi-'));
  const sDir = join(dir, 'pi-sessions');
  try {
    const codexBin = makeMockCodex(dir);
    const piBin = makeMockPi(dir);
    const run = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Hi Pi',
      cwd: dir,
      permission: 'read-only',
      model: 'pi/glm-5.3-flash',
      steering: true
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir, MOCK_PI_MULTI_MSG: '1' });
    assert.equal(run.code, 0, run.err);
    const events = run.out.trim().split('\n').map(l => JSON.parse(l));
    const thinking = events.filter(e => e.type === 'thinking');
    assert.equal(thinking.length, 1);
    assert.equal(thinking[0].text, 'alpha beta');
    const done = events.find(e => e.type === 'done');
    assert.ok(done?.sessionId?.startsWith('pi:'));
    assert.equal(done.model, 'pi/glm-5.3-flash');
    assert.equal(done.text, 'step-one\n\nstep-two');
    assert.equal(done.usage?.inputTokens, 2200);
    assert.equal(done.usage?.cachedInputTokens, 1900);
    assert.equal(done.usage?.outputTokens, 90);
    assert.equal(done.lastUsage?.inputTokens, 1200);
    assert.equal(done.lastUsage?.cachedInputTokens, 1100);
    assert.equal(done.lastUsage?.outputTokens, 40);

    const delTraceFile = join(dir, 'del-trace.jsonl');
    const del = await runOnce('delete', {
      protocolVersion: 1,
      action: 'delete',
      sessionIds: ['codex:thr_del_1', done.sessionId]
    }, { CODEX_BIN: codexBin, PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir, MOCK_CODEX_TRACE: delTraceFile });
    assert.equal(del.code, 0, del.err);
    const delPayload = JSON.parse(del.out.trim());
    assert.equal(delPayload.ok, true);
    assert.deepEqual(delPayload.deleted.sort(), ['codex:thr_del_1', done.sessionId].sort());
    assert.equal(readdirSync(sDir).length, 0);
    const delTraces = readFileSync(delTraceFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const rpcEvents = delTraces.filter(t => t.event === 'thread/archive' || t.event === 'thread/delete' || t.event === 'threadSection/delete' || t.event === 'project/delete').map(t => t.event);
    assert.deepEqual(rpcEvents, ['thread/delete']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config.json hot-reloads pi.enabled, custom projectName/sectionName with retry, and all cleanupPolicy modes without restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-cfg-'));
  const cfgPath = join(dir, 'config.json');
  const traceFile = join(dir, 'cfg-trace.jsonl');
  try {
    const codexBin = makeMockCodex(dir);
    const piBin = makeMockPi(dir);

    // 1. Disable Pi, configure custom section + archive-only cleanup
    writeFileSync(cfgPath, JSON.stringify({
      codex: {
        enabled: true,
        projectName: 'Custom-Project',
        sectionName: 'Custom-AGY',
        cleanupPolicy: 'archive-only',
        disableMemories: true,
        disableHistory: true,
        disableNotify: true
      },
      pi: { enabled: false }
    }), 'utf8');

    const cfgOut = await runOnce('config', {}, { AGY_AGENT_DIRECT_CONFIG: cfgPath });
    assert.equal(cfgOut.code, 0, cfgOut.err);
    const parsedCfg = JSON.parse(cfgOut.out.trim());
    assert.equal(parsedCfg.codex.projectName, 'Custom-Project');
    assert.equal(parsedCfg.codex.sectionName, 'Custom-AGY');
    assert.equal(parsedCfg.codex.cleanupPolicy, 'archive-only');
    assert.equal(parsedCfg.pi.enabled, false);

    // Optional sectionName waits for move + retries once on transient SQLite lock before exit
    const secTrace = join(dir, 'sec-trace.jsonl');
    const secRun = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Check optional section retry',
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, {
      CODEX_BIN: codexBin,
      AGY_AGENT_DIRECT_CONFIG: cfgPath,
      MOCK_CODEX_TRACE: secTrace,
      MOCK_CODEX_AUTO_FINISH: '1',
      MOCK_CODEX_SECTION_RETRY: '1'
    });
    assert.equal(secRun.code, 0, secRun.err);
    const secTraces = readFileSync(secTrace, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(secTraces.filter(t => t.event === 'section_move').length, 2, 'should retry section move once and await completion before exit');

    const probe1 = await runOnce('probe', { protocolVersion: 1, action: 'probe' }, {
      CODEX_BIN: codexBin,
      PI_CLI_BIN: piBin,
      AGY_AGENT_DIRECT_CONFIG: cfgPath
    });
    assert.equal(probe1.code, 0, probe1.err);
    const p1 = JSON.parse(probe1.out.trim());
    assert.equal(p1.available, true);
    assert.equal(p1.models.some(m => m.model.startsWith('pi/')), false);

    // pi/* run rejected cleanly when disabled
    const piBlocked = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'hi',
      cwd: dir,
      permission: 'read-only',
      model: 'pi/default'
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_CONFIG: cfgPath });
    assert.equal(piBlocked.code, 1);
    assert.ok(piBlocked.out.includes('driver-disabled'));

    // archive-only cleanup calls ONLY thread/archive
    const delArchiveOnly = await runOnce('delete', {
      protocolVersion: 1,
      action: 'delete',
      sessionIds: ['codex:thr_arch_1']
    }, { CODEX_BIN: codexBin, AGY_AGENT_DIRECT_CONFIG: cfgPath, MOCK_CODEX_TRACE: traceFile });
    assert.equal(delArchiveOnly.code, 0, delArchiveOnly.err);
    assert.deepEqual(JSON.parse(delArchiveOnly.out.trim()).deleted, ['codex:thr_arch_1']);
    const tArchive = readFileSync(traceFile, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(
      tArchive.filter(t => t.event === 'thread/archive' || t.event === 'thread/delete').map(t => t.event),
      ['thread/archive']
    );

    // 2. Legacy archive-and-delete tries thread/delete directly and falls back to thread/archive only on -32601
    writeFileSync(cfgPath, JSON.stringify({
      codex: { enabled: true, cleanupPolicy: 'archive-and-delete' },
      pi: { enabled: true }
    }), 'utf8');
    const fbTrace = join(dir, 'fb-trace.jsonl');
    const delFallback = await runOnce('delete', {
      protocolVersion: 1,
      action: 'delete',
      sessionIds: ['codex:thr_old_1']
    }, { CODEX_BIN: codexBin, AGY_AGENT_DIRECT_CONFIG: cfgPath, MOCK_CODEX_TRACE: fbTrace, MOCK_CODEX_NO_DELETE: '1' });
    assert.equal(delFallback.code, 0, delFallback.err);
    assert.deepEqual(JSON.parse(delFallback.out.trim()).deleted, ['codex:thr_old_1']);
    const tFb = readFileSync(fbTrace, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(
      tFb.filter(t => t.event === 'thread/archive' || t.event === 'thread/delete').map(t => t.event),
      ['thread/delete', 'thread/archive']
    );

    // 3. Hot-edit config.json to cleanupPolicy: "keep" and pi.enabled: true
    writeFileSync(cfgPath, JSON.stringify({
      codex: { enabled: true, cleanupPolicy: 'keep' },
      pi: { enabled: true }
    }), 'utf8');
    const keepTrace = join(dir, 'keep-trace.jsonl');
    const delKeep = await runOnce('delete', {
      protocolVersion: 1,
      action: 'delete',
      sessionIds: ['codex:thr_keep_1']
    }, { CODEX_BIN: codexBin, AGY_AGENT_DIRECT_CONFIG: cfgPath, MOCK_CODEX_TRACE: keepTrace });
    assert.equal(delKeep.code, 0, delKeep.err);
    assert.equal(JSON.parse(delKeep.out.trim()).ok, true);
    assert.equal(existsSync(keepTrace), false, 'cleanupPolicy=keep should not even spawn codex');

    const probe2 = await runOnce('probe', { protocolVersion: 1, action: 'probe' }, {
      CODEX_BIN: codexBin,
      PI_CLI_BIN: piBin,
      AGY_AGENT_DIRECT_CONFIG: cfgPath
    });
    assert.equal(probe2.code, 0, probe2.err);
    assert.equal(JSON.parse(probe2.out.trim()).models.some(m => m.model === 'pi/glm-5.3-flash'), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex/* sends localImage items in turn/start, pi/* sends base64 ImageContent with magic-byte MIME, and invalid images fail fast even when steering keeps stdin open', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-images-'));
  const codexTrace = join(dir, 'codex-trace.jsonl');
  const piTrace = join(dir, 'pi-trace.jsonl');
  const sDir = join(dir, 'pi-sessions');
  // Valid 1x1 PNG bytes saved with .jpg extension to verify magic-byte MIME detection beats extension
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=',
    'base64'
  );
  const imgFile = join(dir, 'misnamed-png.jpg');
  const badTextFile = join(dir, 'not-an-image.txt');
  writeFileSync(imgFile, pngBytes);
  writeFileSync(badTextFile, 'plain text');

  try {
    const codexBin = makeMockCodex(dir);
    const piBin = makeMockPi(dir);

    // 1. Probe exposes inputModalities / supportsImages for both drivers
    const probeRes = await runOnce('probe', { protocolVersion: 1, action: 'probe' }, { CODEX_BIN: codexBin, PI_CLI_BIN: piBin });
    assert.equal(probeRes.code, 0, probeRes.err);
    const probeData = JSON.parse(probeRes.out.trim());
    const codexModel = probeData.models.find(m => m.model === 'codex/gpt-6-luna');
    const piModel = probeData.models.find(m => m.model === 'pi/glm-5.3-flash');
    assert.equal(codexModel?.supportsImages, true);
    assert.deepEqual(codexModel?.inputModalities, ['text', 'image']);
    assert.equal(piModel?.supportsImages, true);
    assert.deepEqual(piModel?.inputModalities, ['text', 'image']);

    // 2. Codex image-only turn (empty prompt + relative image path)
    const codexRes = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: '',
      images: ['misnamed-png.jpg'],
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna',
      ephemeral: true
    }, { CODEX_BIN: codexBin, MOCK_CODEX_TRACE: codexTrace, MOCK_CODEX_AUTO_FINISH: '1' });
    assert.equal(codexRes.code, 0, codexRes.err);
    const codexTraces = readFileSync(codexTrace, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const turnStart = codexTraces.find(t => t.event === 'turn_start');
    assert.deepEqual(turnStart?.input, [{ type: 'localImage', path: imgFile }]);

    // 3. Pi prompt carries base64 ImageContent with magic-detected image/png MIME type
    const piRes = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Describe this screenshot',
      images: [imgFile],
      cwd: dir,
      permission: 'read-only',
      model: 'pi/glm-5.3-flash'
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir, MOCK_PI_TRACE: piTrace });
    assert.equal(piRes.code, 0, piRes.err);
    const piTraces = readFileSync(piTrace, 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const piPrompt = piTraces.find(t => t.event === 'prompt');
    assert.equal(piPrompt?.message, 'Describe this screenshot');
    assert.deepEqual(piPrompt?.images, [{ type: 'image', data: pngBytes.toString('base64'), mimeType: 'image/png' }]);

    // 4. Missing or unsupported image fails fast EVEN WHEN steering: true leaves stdin open (regression for stdinRl hang)
    const missingRes = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Check missing',
      images: [join(dir, 'does-not-exist.png')],
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna',
      steering: true
    }, { CODEX_BIN: codexBin }, { keepStdinOpen: true });
    assert.notEqual(missingRes.code, 0);
    const missingEvt = JSON.parse(missingRes.out.trim().split('\n')[0]);
    assert.equal(missingEvt.type, 'error');
    assert.equal(missingEvt.code, 'invalid-image');

    const badFmtRes = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Check bad format',
      images: [badTextFile],
      cwd: dir,
      permission: 'read-only',
      model: 'pi/glm-5.3-flash',
      steering: true
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir }, { keepStdinOpen: true });
    assert.notEqual(badFmtRes.code, 0);
    const badFmtEvt = JSON.parse(badFmtRes.out.trim().split('\n')[0]);
    assert.equal(badFmtEvt.type, 'error');
    assert.equal(badFmtEvt.code, 'unsupported-image-format');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('manifests and source files are valid and contain zero forbidden middle dots', () => {
  const dotRe = /[\u00b7\u2022\u2027\u30fb]/u;
  for (const rel of ['plugin.json', 'subagent-adapter.json', 'package.json', 'config.json', 'README.md', 'MAINTENANCE.md', 'adapter.mjs', 'lib/config.mjs', 'lib/images.mjs', 'drivers/codex-app.mjs', 'drivers/pi-rpc.mjs']) {
    const txt = readFileSync(join(MOD_ROOT, rel), 'utf8');
    assert.equal(dotRe.test(txt), false, `Forbidden middle dot in ${rel}`);
    if (rel.endsWith('.json')) JSON.parse(txt);
  }
});
