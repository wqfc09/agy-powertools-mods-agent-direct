import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { loadPiImageContents } from '../lib/images.mjs';

const PERMISSION_PROFILES = Object.freeze({
  'read-only': Object.freeze({ tools: 'read,grep,find,ls', disableExtensions: true }),
  'workspace-write': Object.freeze({ tools: 'read,grep,find,ls,edit,write', disableExtensions: true }),
  'workspace-exec': Object.freeze({ tools: 'read,grep,find,ls,edit,write,bash', disableExtensions: true }),
  'full-access': Object.freeze({ tools: 'read,grep,find,ls,edit,write,bash', disableExtensions: false })
});

const EFFORT_TO_THINKING = Object.freeze({
  none: 'off',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh'
});

const BLOCKING_UI_METHODS = new Set(['select', 'confirm', 'input', 'editor']);
const WRITE_TOOLS = new Set(['edit', 'write', 'patch', 'edit_file', 'write_file', 'apply_patch', 'multi_edit', 'create_file', 'delete_file']);
const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const SHUTDOWN_SIGTERM_DELAY_MS = 500;
const LEGACY_AGENT_END_FALLBACK_MS = 350;

function splitJsonlBuffer(buf) {
  const parts = buf.split('\n');
  const rest = parts.pop() ?? '';
  const lines = parts.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
  return { lines, rest };
}

function resolvePiSpawn(args) {
  const bin = (process.env.PI_CLI_BIN || '').trim() || 'pi';
  if (/\.(?:mjs|cjs|js)$/i.test(bin)) return { cmd: process.execPath, args: [bin, ...args] };
  return { cmd: bin, args };
}

function sessionsDir() {
  const dir = (process.env.AGY_AGENT_DIRECT_PI_SESSIONS_DIR || process.env.AGY_PI_SESSIONS_DIR || '').trim()
    || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-powertools-mods-agent-direct', 'pi-sessions');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function isPathInsideDir(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  try {
    const realRoot = realpathSync(rootDir);
    const parent = dirname(resolve(targetPath));
    const realParent = existsSync(parent) ? realpathSync(parent) : parent;
    const candidate = join(realParent, relative(parent, resolve(targetPath)));
    const rel = relative(realRoot, candidate);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

function isContainedRegularFile(rootDir, targetPath) {
  if (!isPathInsideDir(rootDir, targetPath)) return false;
  try {
    const st = lstatSync(targetPath);
    if (!st.isFile() || st.isSymbolicLink()) return false;
    const realRoot = realpathSync(rootDir);
    const realTarget = realpathSync(targetPath);
    const rel = relative(realRoot, realTarget);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false;
  }
}

function sessionMetaPath(sDir, sid) {
  return join(sDir, `${sid}.meta.json`);
}

function writeSessionMeta(sDir, sid, sessionFile, piSessionId = '') {
  if (!sDir || !sid || !sessionFile) return;
  if (!isPathInsideDir(sDir, sessionFile)) return;
  const metaFile = sessionMetaPath(sDir, sid);
  const tmpFile = `${metaFile}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpFile, JSON.stringify({
      sessionId: sid,
      sessionFile,
      ...(piSessionId ? { piSessionId } : {}),
      updatedAt: Date.now()
    }), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpFile, metaFile);
  } catch {}
}

function resolveExistingSessionFile(sDir, sid) {
  const metaFile = sessionMetaPath(sDir, sid);
  if (isContainedRegularFile(sDir, metaFile)) {
    try {
      const parsed = JSON.parse(readFileSync(metaFile, 'utf8'));
      if (typeof parsed?.sessionFile === 'string' && isContainedRegularFile(sDir, parsed.sessionFile)) {
        return parsed.sessionFile;
      }
    } catch {}
  }
  const direct = join(sDir, `${sid}.jsonl`);
  if (isContainedRegularFile(sDir, direct)) return direct;
  try {
    for (const name of readdirSync(sDir)) {
      if (!name.endsWith('.jsonl')) continue;
      if (name === `${sid}.jsonl` || name.endsWith(`_${sid}.jsonl`)) {
        const candidate = join(sDir, name);
        if (isContainedRegularFile(sDir, candidate)) return candidate;
      }
    }
  } catch {}
  return '';
}

function listJsonlFiles(sDir) {
  try {
    return readdirSync(sDir).filter(f => f.endsWith('.jsonl')).map(f => join(sDir, f));
  } catch {
    return [];
  }
}

function formatResumeCommand(sessionFile) {
  if (!sessionFile) return '';
  return /\s/.test(sessionFile) ? `pi --session "${sessionFile.replace(/"/g, '\\"')}"` : `pi --session ${sessionFile}`;
}

function runQuickCommand(args, timeoutMs = 1500) {
  return new Promise(resolveCmd => {
    const target = resolvePiSpawn(args);
    let child;
    try {
      child = spawn(target.cmd, target.args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolveCmd({ ok: false, stdout: '', stderr: err?.message || String(err) });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = ok => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolveCmd({ ok, stdout, stderr });
    };
    const timer = setTimeout(() => { try { child.kill('SIGTERM'); } catch {} finish(false); }, timeoutMs);
    timer.unref?.();
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', d => { stderr += d; });
    child.once('error', err => { stderr += err?.message || String(err); finish(false); });
    child.once('close', code => finish(code === 0));
  });
}

function probeModelsViaRpc(timeoutMs = 2000) {
  return new Promise(resolveProbe => {
    let settled = false;
    let defaultModel = '';
    let models = [];
    let gotModels = false;
    let gotState = false;
    let child;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child?.stdin?.end(); } catch {}
      try { child?.kill('SIGTERM'); } catch {}
      resolveProbe({ defaultModel, models });
    };

    try {
      const target = resolvePiSpawn(['--mode', 'rpc', '--no-session', '--no-extensions', '--no-skills']);
      child = spawn(target.cmd, target.args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch {
      resolveProbe({ defaultModel: '', models: [] });
      return;
    }

    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();

    let buf = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      buf += chunk;
      const framed = splitJsonlBuffer(buf);
      buf = framed.rest;
      for (const line of framed.lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (msg.type === 'response' && msg.id === 'probe_models') {
          const list = Array.isArray(msg.data?.models) ? msg.data.models : (Array.isArray(msg.data) ? msg.data : []);
          models = list
            .map(m => {
              const id = typeof m === 'string' ? m : (m?.id || m?.model || '');
              if (!id) return null;
              const modalities = Array.isArray(m?.input)
                ? m.input.map(v => String(v || '').trim().toLowerCase()).filter(Boolean)
                : [];
              return {
                model: String(id),
                ...(m?.name ? { displayName: String(m.name) } : {}),
                ...(Number.isFinite(Number(m?.contextWindow)) ? { contextWindow: Math.floor(Number(m.contextWindow)) } : {}),
                ...(modalities.length > 0 ? { inputModalities: modalities, supportsImages: modalities.includes('image') } : {})
              };
            })
            .filter(Boolean)
            .slice(0, 60);
          gotModels = true;
        } else if (msg.type === 'response' && msg.id === 'probe_state') {
          const cur = msg.data?.model?.id || msg.data?.model || '';
          if (typeof cur === 'string' && cur.trim()) defaultModel = cur.trim();
          gotState = true;
        }
        if (gotModels && gotState) finish();
      }
    });

    child.once('error', finish);
    child.once('close', finish);

    const send = obj => {
      try { if (child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n'); } catch {}
    };
    send({ id: 'probe_models', type: 'get_available_models' });
    send({ id: 'probe_state', type: 'get_state' });
  });
}

export async function probePiDriver() {
  const ver = await runQuickCommand(['--version'], 1200);
  if (!ver.ok) {
    return { available: false, error: 'Pi CLI not found in PATH', models: [] };
  }
  const version = (ver.stdout.trim().match(/[\d]+\.[\d]+\.[\d]+[^\s]*/)?.[0] || ver.stdout.trim()).slice(0, 48);
  const rpcInfo = await probeModelsViaRpc(2000);
  return {
    available: true,
    version,
    defaultModel: rpcInfo.defaultModel || 'default',
    models: rpcInfo.models
  };
}

export async function deletePiSessions(rawIds) {
  const sDir = sessionsDir();
  const deleted = [];
  const notFound = [];
  const failed = [];
  for (const rawId of (Array.isArray(rawIds) ? rawIds : [])) {
    const sid = typeof rawId === 'string' ? rawId.trim() : '';
    if (!sid || !SESSION_ID_RE.test(sid)) {
      if (sid) failed.push(sid);
      continue;
    }
    const metaFile = sessionMetaPath(sDir, sid);
    const sessionFile = resolveExistingSessionFile(sDir, sid);
    const hasMeta = isContainedRegularFile(sDir, metaFile);
    const hasSession = Boolean(sessionFile && isContainedRegularFile(sDir, sessionFile));
    if (!hasMeta && !hasSession) {
      notFound.push(sid);
      continue;
    }
    try {
      if (hasSession) unlinkSync(sessionFile);
      if (hasMeta) unlinkSync(metaFile);
      deleted.push(sid);
    } catch {
      failed.push(sid);
    }
  }
  return { ok: failed.length === 0, deleted, notFound, failed };
}

export async function runPiDriver(req, stdinRl, emit) {
  const sessionPrefix = typeof req.sessionPrefix === 'string' ? req.sessionPrefix : '';
  const modelPrefix = typeof req.modelPrefix === 'string' ? req.modelPrefix : '';
  const formatSid = sid => (sid ? `${sessionPrefix}${sid}` : '');
  const formatModel = m => (m && m !== 'default' ? `${modelPrefix}${m}` : `${modelPrefix}default`);

  const permissionKey = Object.hasOwn(PERMISSION_PROFILES, req.permission) ? req.permission : 'read-only';
  const profile = PERMISSION_PROFILES[permissionKey];
  const ephemeral = Boolean(req.ephemeral);
  const cwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : process.cwd();

  let initialImages = [];
  try {
    initialImages = loadPiImageContents(req.images, cwd);
  } catch (err) {
    try { stdinRl?.close(); } catch {}
    emit({ type: 'error', code: err?.code || 'invalid-image', message: String(err?.message || err) });
    process.exitCode = 1;
    return;
  }

  const rawRequestedSid = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
  if (!ephemeral && rawRequestedSid && !SESSION_ID_RE.test(rawRequestedSid)) {
    try { stdinRl?.close(); } catch {}
    emit({ type: 'error', code: 'invalid-session-id', message: 'Invalid sessionId format' });
    process.exitCode = 1;
    return;
  }

  const sDir = ephemeral ? '' : sessionsDir();
  let resolvedSessionFile = '';
  if (!ephemeral && rawRequestedSid) {
    resolvedSessionFile = resolveExistingSessionFile(sDir, rawRequestedSid);
    if (!resolvedSessionFile) {
      try { stdinRl?.close(); } catch {}
      emit({ type: 'error', code: 'session-not-found', message: `Pi session not found: ${rawRequestedSid}` });
      process.exitCode = 1;
      return;
    }
  }

  const activeSid = ephemeral ? '' : (rawRequestedSid || `pi_${randomBytes(6).toString('hex')}`);
  const preExistingJsonl = (!ephemeral && !resolvedSessionFile) ? new Set(listJsonlFiles(sDir)) : null;

  const args = ['--mode', 'rpc', '--tools', profile.tools];
  if (profile.disableExtensions) args.push('--no-extensions');
  if (ephemeral) {
    args.push('--no-session');
  } else {
    args.push('--session-dir', sDir);
    if (resolvedSessionFile) args.push('--session', resolvedSessionFile);
  }
  if (req.model && req.model !== 'default') args.push('--model', String(req.model));
  const mappedThinking = req.reasoningEffort
    ? (EFFORT_TO_THINKING[String(req.reasoningEffort).trim()] || '')
    : '';
  if (mappedThinking) args.push('--thinking', mappedThinking);

  let activeModel = req.model || 'default';
  emit({
    type: 'init',
    ...(activeSid ? { sessionId: formatSid(activeSid) } : {}),
    model: formatModel(activeModel)
  });

  const target = resolvePiSpawn(args);
  const child = spawn(target.cmd, target.args, {
    cwd,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const send = obj => {
    try { if (!child.stdin.destroyed && child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n'); } catch {}
  };

  let aborting = false;
  let shuttingDown = false;
  let legacySettleTimer = null;
  const clearLegacySettleTimer = () => {
    if (legacySettleTimer) {
      clearTimeout(legacySettleTimer);
      legacySettleTimer = null;
    }
  };
  const shutdownChild = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearLegacySettleTimer();
    try { child.stdin.end(); } catch {}
    setTimeout(() => { try { child.kill('SIGTERM'); } catch {} }, SHUTDOWN_SIGTERM_DELAY_MS).unref?.();
  };

  const onSigTerm = () => {
    if (aborting) return;
    aborting = true;
    clearLegacySettleTimer();
    send({ id: 'clear_1', type: 'clear_queue' });
    send({ id: 'abort_1', type: 'abort' });
    setTimeout(() => shutdownChild(), 250).unref?.();
  };
  process.once('SIGTERM', onSigTerm);
  process.once('SIGINT', onSigTerm);

  let buf = '';
  let errText = '';
  let finalText = '';
  let msgStreamedText = '';
  let reasoningBuf = '';
  let blockedPromptError = '';
  let promptRejectedError = '';
  let piReportedSessionId = '';
  let steerSeq = 0;
  const pendingUiRequests = new Map();
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 };
  let lastUsage = null;
  let sawMessageUsage = false;

  const normalizePiUsage = raw => {
    if (!raw || typeof raw !== 'object') return null;
    const rawInput = Math.max(0, Number(raw.input ?? raw.inputTokens ?? 0) || 0);
    const outputTokens = Math.max(0, Number(raw.output ?? raw.outputTokens ?? 0) || 0);
    const cachedInputTokens = Math.max(0, Number(raw.cacheRead ?? raw.cachedInputTokens ?? 0) || 0);
    const cacheWrite = Math.max(0, Number(raw.cacheWrite ?? 0) || 0);
    const reportedTotal = Math.max(0, Number(raw.totalTokens ?? 0) || 0);
    const isSplitInput = raw.input !== undefined && raw.inputTokens === undefined;
    const inputTokens = isSplitInput
      ? (rawInput + cachedInputTokens + cacheWrite)
      : Math.max(rawInput, cachedInputTokens);
    const totalTokens = reportedTotal > 0 ? Math.max(reportedTotal, inputTokens + outputTokens) : (inputTokens + outputTokens);
    if (inputTokens === 0 && outputTokens === 0 && totalTokens === 0) return null;
    return { inputTokens, outputTokens, cachedInputTokens, totalTokens };
  };

  const flushReasoning = () => {
    const clean = reasoningBuf.trim();
    if (!clean) return;
    reasoningBuf = '';
    emit({ type: 'thinking', text: clean.slice(0, 4000) });
  };

  if (stdinRl && req.steering === true) {
    stdinRl.on('line', line => {
      if (!line.trim() || shuttingDown || aborting) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'steer' && typeof msg.message === 'string' && msg.message.trim()) {
        const label = msg.source === 'user' ? '[User Guidance]' : '[Parent Guidance]';
        clearLegacySettleTimer();
        let steerImages = [];
        if (Array.isArray(msg.images) && msg.images.length > 0) {
          try {
            steerImages = loadPiImageContents(msg.images, cwd);
          } catch {}
        }
        send({
          id: `steer_${++steerSeq}`,
          type: 'steer',
          message: `${label} ${msg.message.trim()}`,
          ...(steerImages.length > 0 ? { images: steerImages } : {})
        });
        return;
      }
      if (msg.type === 'question_reply') {
        const key = String(msg.requestId || '');
        const pending = pendingUiRequests.get(key) || (pendingUiRequests.size === 1 ? [...pendingUiRequests.values()][0] : null);
        if (!pending) return;
        pendingUiRequests.delete(pending.key);
        const answerText = (msg.answered === true && typeof msg.answer === 'string' && msg.answer.trim())
          ? msg.answer.trim()
          : '';
        if (!answerText) {
          send({
            type: 'extension_ui_response',
            id: pending.id,
            ...(pending.requestGeneration !== undefined ? { requestGeneration: pending.requestGeneration } : {}),
            cancelled: true
          });
          return;
        }
        const isConfirm = pending.method === 'confirm';
        const confirmed = /^(?:y|yes|true|ok|confirm|1|是|确认|继续)$/i.test(answerText);
        send({
          type: 'extension_ui_response',
          id: pending.id,
          ...(pending.requestGeneration !== undefined ? { requestGeneration: pending.requestGeneration } : {}),
          ...(isConfirm ? { confirmed } : { value: answerText })
        });
      }
    });
  }

  child.stdout.setEncoding('utf8').on('data', chunk => {
    buf += chunk;
    const framed = splitJsonlBuffer(buf);
    buf = framed.rest;
    for (const raw of framed.lines) {
      if (!raw.trim()) continue;
      let ev;
      try { ev = JSON.parse(raw); } catch { continue; }
      const evType = String(ev.type || '');

      if (evType !== 'agent_end' && evType !== 'agent_settled') clearLegacySettleTimer();

      if (evType === 'response') {
        if (ev.id === 'state_init' && ev.success !== false && ev.data && typeof ev.data === 'object') {
          if (typeof ev.data.sessionId === 'string' && SESSION_ID_RE.test(ev.data.sessionId.trim())) {
            piReportedSessionId = ev.data.sessionId.trim();
          }
          if (!ephemeral && typeof ev.data.sessionFile === 'string' && ev.data.sessionFile.trim()) {
            const candidate = ev.data.sessionFile.trim();
            if (isPathInsideDir(sDir, candidate)) {
              resolvedSessionFile = candidate;
              writeSessionMeta(sDir, activeSid, resolvedSessionFile, piReportedSessionId);
            }
          }
          const stateModel = typeof ev.data.model === 'string'
            ? ev.data.model
            : (typeof ev.data.model?.id === 'string' ? ev.data.model.id : '');
          const stateCw = Number(ev.data.model?.contextWindow ?? ev.data.contextWindow);
          if (stateModel && stateModel !== 'default') activeModel = stateModel;
          if ((stateModel && stateModel !== 'default') || (Number.isFinite(stateCw) && stateCw >= 1024)) {
            emit({
              type: 'phase',
              phase: 'thinking',
              ...(activeSid ? { sessionId: formatSid(activeSid) } : {}),
              model: formatModel(activeModel),
              ...(Number.isFinite(stateCw) && stateCw >= 1024 ? { contextWindow: Math.floor(stateCw) } : {})
            });
          }
          continue;
        }
        if (ev.id === 'prompt_1' || ev.command === 'prompt' || ev.command === 'parse') {
          if (ev.success === false) {
            promptRejectedError = String(ev.error || 'Pi rejected prompt command');
            emit({ type: 'error', code: 'prompt-rejected', message: promptRejectedError });
            shutdownChild();
            continue;
          }
          if (ev.data?.disposition === 'handled') {
            if (typeof ev.data?.message === 'string' && ev.data.message && !finalText) finalText = ev.data.message;
            shutdownChild();
          }
        }
        continue;
      }

      if (evType === 'extension_ui_request') {
        const method = String(ev.method || '');
        if (BLOCKING_UI_METHODS.has(method)) {
          if (req.steering === true && stdinRl) {
            flushReasoning();
            const key = String(ev.id || `ui_${pendingUiRequests.size + 1}`);
            pendingUiRequests.set(key, { key, id: ev.id, method, requestGeneration: ev.requestGeneration });
            const title = String(ev.title || ev.message || method).slice(0, 320);
            const rawOpts = Array.isArray(ev.options)
              ? ev.options.map(o => (typeof o === 'string' ? o : String(o?.label || o?.value || ''))).filter(Boolean).slice(0, 6)
              : (method === 'confirm' ? ['Yes', 'No'] : []);
            emit({ type: 'question', requestId: key, question: title, options: rawOpts, waitMs: 180_000 });
            continue;
          }
          send({
            type: 'extension_ui_response',
            id: ev.id,
            ...(ev.requestGeneration !== undefined ? { requestGeneration: ev.requestGeneration } : {}),
            cancelled: true
          });
          const title = String(ev.title || ev.message || method).slice(0, 180);
          blockedPromptError = `Pi extension requested interactive confirmation: ${title}`;
          emit({ type: 'error', code: 'needs-input', message: blockedPromptError });
          send({ id: 'clear_ui', type: 'clear_queue' });
          send({ id: 'abort_ui', type: 'abort' });
          shutdownChild();
        }
        continue;
      }

      if (evType === 'message_start') {
        msgStreamedText = '';
        continue;
      }

      if (evType === 'message_update') {
        const deltaType = String(ev.assistantMessageEvent?.type || ev.deltaType || '');
        const text = String(ev.assistantMessageEvent?.delta ?? ev.delta ?? ev.text ?? '');
        if (!text) continue;
        if (deltaType === 'thinking_delta' || deltaType === 'thinking') {
          reasoningBuf += text;
        } else if (!deltaType || deltaType === 'text_delta' || deltaType === 'text') {
          flushReasoning();
          if (!msgStreamedText && finalText && !finalText.endsWith('\n')) {
            finalText += '\n\n';
            emit({ type: 'delta', text: '\n\n' });
          }
          msgStreamedText += text;
          finalText += text;
          emit({ type: 'delta', text });
        }
        continue;
      }

      if (evType === 'tool_execution_start') {
        flushReasoning();
        const toolName = String(ev.toolName || ev.name || 'tool');
        const isWriteTool = WRITE_TOOLS.has(toolName.toLowerCase());
        emit({
          type: 'tool_start',
          id: String(ev.toolCallId || ev.id || ''),
          name: toolName,
          ...(isWriteTool && ev.args?.path ? { path: String(ev.args.path) } : {})
        });
        continue;
      }

      if (evType === 'tool_execution_update') {
        emit({ type: 'phase', phase: 'tool' });
        continue;
      }

      if (evType === 'tool_execution_end') {
        flushReasoning();
        const toolName = String(ev.toolName || ev.name || 'tool');
        const isWriteTool = WRITE_TOOLS.has(toolName.toLowerCase());
        emit({
          type: 'tool_end',
          id: String(ev.toolCallId || ev.id || ''),
          name: toolName,
          ok: ev.isError !== true && ev.ok !== false,
          ...(isWriteTool && ev.args?.path ? { path: String(ev.args.path) } : {}),
          ...(typeof ev.result === 'string' ? { output: ev.result.slice(0, 2000) } : {})
        });
        continue;
      }

      if (evType === 'message_end' || evType === 'agent_end' || evType === 'agent_settled') {
        flushReasoning();
        const stepUsage = normalizePiUsage(ev.message?.usage || ev.usage);
        if (stepUsage) {
          if (evType === 'message_end') {
            sawMessageUsage = true;
            lastUsage = stepUsage;
            usage = {
              inputTokens: usage.inputTokens + stepUsage.inputTokens,
              outputTokens: usage.outputTokens + stepUsage.outputTokens,
              cachedInputTokens: usage.cachedInputTokens + stepUsage.cachedInputTokens,
              totalTokens: usage.totalTokens + stepUsage.totalTokens
            };
            emit({ type: 'usage', ...usage, lastUsage });
          } else if (!sawMessageUsage) {
            lastUsage = stepUsage;
            usage = stepUsage;
            emit({ type: 'usage', ...usage, lastUsage });
          }
        }
        if (evType === 'message_end') {
          const endText = typeof ev.message?.text === 'string' ? ev.message.text : '';
          if (endText && !msgStreamedText) {
            if (finalText && !finalText.endsWith('\n')) finalText += '\n\n';
            finalText += endText;
          }
          msgStreamedText = '';
        }
        if (evType === 'agent_settled') {
          shutdownChild();
        } else if (evType === 'agent_end') {
          clearLegacySettleTimer();
          legacySettleTimer = setTimeout(() => { legacySettleTimer = null; shutdownChild(); }, LEGACY_AGENT_END_FALLBACK_MS);
          legacySettleTimer.unref?.();
        }
      }
    }
  });

  child.stderr.setEncoding('utf8').on('data', chunk => {
    if (errText.length < 4096) errText += chunk;
  });

  if (!ephemeral) send({ id: 'state_init', type: 'get_state' });
  const combinedPrompt = req.systemPrompt ? `${req.systemPrompt}\n\n${req.prompt}` : String(req.prompt || '');
  send({
    id: 'prompt_1',
    type: 'prompt',
    message: combinedPrompt,
    ...(initialImages.length > 0 ? { images: initialImages } : {})
  });

  await new Promise(resolveRun => {
    child.once('error', err => {
      clearLegacySettleTimer();
      try { stdinRl?.close(); } catch {}
      emit({ type: 'error', message: err?.message || String(err) });
      process.exitCode = 1;
      resolveRun();
    });
    child.once('close', code => {
      clearLegacySettleTimer();
      process.removeListener('SIGTERM', onSigTerm);
      process.removeListener('SIGINT', onSigTerm);
      flushReasoning();
      try { stdinRl?.close(); } catch {}

      if (blockedPromptError || promptRejectedError || aborting) {
        process.exitCode = 1;
        resolveRun();
        return;
      }
      if (code !== 0 && !finalText.trim()) {
        emit({ type: 'error', message: errText.trim() || `pi exited with code ${code}` });
        process.exitCode = 1;
        resolveRun();
        return;
      }

      if (!ephemeral && !resolvedSessionFile && preExistingJsonl) {
        const created = listJsonlFiles(sDir).find(f => !preExistingJsonl.has(f));
        if (created) resolvedSessionFile = created;
      }
      if (!ephemeral && activeSid && resolvedSessionFile && isContainedRegularFile(sDir, resolvedSessionFile)) {
        writeSessionMeta(sDir, activeSid, resolvedSessionFile, piReportedSessionId);
      }
      const resumeCmd = (!ephemeral && resolvedSessionFile && isContainedRegularFile(sDir, resolvedSessionFile))
        ? formatResumeCommand(resolvedSessionFile)
        : '';

      emit({
        type: 'done',
        text: finalText.trim(),
        ...(activeSid ? { sessionId: formatSid(activeSid) } : {}),
        model: formatModel(activeModel),
        ...(resumeCmd ? { resumeCommand: resumeCmd } : {}),
        ...(usage.totalTokens > 0 ? { usage } : {}),
        ...(lastUsage ? { lastUsage } : {})
      });
      resolveRun();
    });
  });
}
