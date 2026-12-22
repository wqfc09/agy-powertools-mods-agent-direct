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
    record({ event: 'section_move', threadId: msg.params?.threadId, sectionId: msg.params?.sectionId });
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'thread/start' || msg.method === 'thread/resume') {
    if (msg.params?.threadId) rootTid = msg.params.threadId;
    send({ id: msg.id, result: { thread: { id: rootTid, model: 'gpt-6-luna' } } });
    return;
  }
  if (msg.method === 'turn/start') {
    record({ event: 'turn_start', input: msg.params?.input || [] });
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: rootTid, turn: { id: turnId } } });
    // Emit nested grandchild agent activity + child thread events!
    send({ method: 'item/started', params: { threadId: rootTid, item: { type: 'collabAgentToolCall', id: 'col_1', tool: 'spawnAgent', receiverThreadIds: ['thr_child_9'], model: 'gpt-6-luna', reasoningEffort: 'low', prompt: 'Inspect child', agentsStates: { thr_child_9: { status: 'running' } } } } });
    send({ method: 'thread/started', params: { threadId: 'thr_child_9', thread: { id: 'thr_child_9', model: 'gpt-6-luna', source: { subAgent: { thread_spawn: { agent_nickname: 'Hooke', agent_role: 'explorer', agent_path: '/root/a' } } } } } });
    send({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_child_9', delta: 'child ' } });
    send({ method: 'item/reasoning/summaryTextDelta', params: { threadId: 'thr_child_9', delta: 'reason' } });
    send({ method: 'thread/tokenUsage/updated', params: { threadId: 'thr_child_9', tokenUsage: { total: { inputTokens: 800, outputTokens: 50, cachedInputTokens: 200, totalTokens: 850 }, modelContextWindow: 380000 } } });
    send({ method: 'item/agentMessage/delta', params: { threadId: 'thr_child_9', delta: 'Child done' } });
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
  if (msg.method === 'thread/archive' || msg.method === 'thread/delete' || msg.method === 'threadSection/delete') {
    record({ event: msg.method, threadId: msg.params?.threadId || '', sectionId: msg.params?.sectionId || '' });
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
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'alpha ' } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'beta' } });
    send({ type: 'message_end', message: { usage: { input: 200, cacheRead: 800, output: 50 } } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'pi-ok' } });
    send({ type: 'message_end', message: { text: 'pi-ok', usage: { input: 100, cacheRead: 1100, output: 40 } } });
    send({ type: 'agent_settled' });
  }
});
`, 'utf8');
  return p;
}

function runOnce(action, payload, env) {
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
    child.stdin.end(JSON.stringify(payload) + '\n', 'utf8');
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

test('codex/* driver disables memories/history/notify, groups into AGY-Powertools section without auto-archiving, supports AGY_CODEX_HOME, emits PR 4 child events, and steers', async () => {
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
          if (!steered && evt.type === 'child_agent' && evt.status === 'completed') {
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
    const childThink = events.find(e => e.type === 'thinking' && e.childId === 'thr_child_9');
    assert.equal(childThink?.text, 'child reason');
    const childUsage = events.find(e => e.type === 'usage' && e.childId === 'thr_child_9');
    assert.equal(childUsage?.totalTokens, 850);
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
    assert.ok(traces.some(t => t.event === 'section_create' && t.name === 'AGY-Powertools'));
    assert.ok(traces.some(t => t.event === 'section_move' && t.threadId === 'thr_root_1' && t.sectionId === 'sec_agy_1'));
    assert.equal(traces.some(t => t.event === 'thread/archive'), false);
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

test('pi/* driver routes session prefix and unified delete cleans both codex:* and pi:* sessions', async () => {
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
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir });
    assert.equal(run.code, 0, run.err);
    const events = run.out.trim().split('\n').map(l => JSON.parse(l));
    const thinking = events.filter(e => e.type === 'thinking');
    assert.equal(thinking.length, 1);
    assert.equal(thinking[0].text, 'alpha beta');
    const done = events.find(e => e.type === 'done');
    assert.ok(done?.sessionId?.startsWith('pi:'));
    assert.equal(done.model, 'pi/glm-5.3-flash');
    assert.equal(done.text, 'pi-ok');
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
    const rpcEvents = delTraces.filter(t => t.event === 'thread/archive' || t.event === 'thread/delete' || t.event === 'threadSection/delete').map(t => t.event);
    assert.deepEqual(rpcEvents, ['thread/archive', 'thread/delete']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config.json hot-reloads pi.enabled, custom sectionName, and all three cleanupPolicy modes without restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-direct-cfg-'));
  const cfgPath = join(dir, 'config.json');
  const traceFile = join(dir, 'cfg-trace.jsonl');
  try {
    const codexBin = makeMockCodex(dir);
    const piBin = makeMockPi(dir);

    // 1. Disable Pi and set custom section + archive-only cleanup
    writeFileSync(cfgPath, JSON.stringify({
      codex: {
        enabled: true,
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
    assert.equal(parsedCfg.codex.sectionName, 'Custom-AGY');
    assert.equal(parsedCfg.codex.cleanupPolicy, 'archive-only');
    assert.equal(parsedCfg.pi.enabled, false);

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

    // 2. Hot-edit config.json to cleanupPolicy: "keep" and pi.enabled: true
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

test('codex/* sends localImage items in turn/start, pi/* sends base64 ImageContent with magic-byte MIME, and invalid images fail fast before spawning', async () => {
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

    // 4. Missing or unsupported image fails fast with structured error
    const missingRes = await runOnce('run', {
      protocolVersion: 1,
      action: 'run',
      prompt: 'Check missing',
      images: [join(dir, 'does-not-exist.png')],
      cwd: dir,
      permission: 'read-only',
      model: 'codex/gpt-6-luna'
    }, { CODEX_BIN: codexBin });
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
      model: 'pi/glm-5.3-flash'
    }, { PI_CLI_BIN: piBin, AGY_AGENT_DIRECT_PI_SESSIONS_DIR: sDir });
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
