import { spawn, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import readline from 'node:readline';
import { loadBridgeConfig } from '../lib/config.mjs';
import { buildCodexUserInput } from '../lib/images.mjs';

const CLIENT_INFO = Object.freeze({ name: 'agy-powertools-mods-agent-direct', version: '0.1.0' });
const VALID_EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;

function sanitizeText(value, maxLen = 300) {
  if (typeof value !== 'string') return '';
  const clean = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ')
    .replace(/\s*[\u00b7\u2022\u2027\u30fb]\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > maxLen ? clean.slice(0, maxLen).trimEnd() : clean;
}

export function resolveCodexBinary() {
  const fromEnv = (process.env.CODEX_BIN || '').trim();
  if (fromEnv && existsSync(fromEnv)) return fromEnv;

  const isWin = process.platform === 'win32';
  const candidates = [];
  const pathEnv = process.env.PATH || '';
  const sep = isWin ? ';' : ':';
  const names = isWin ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex'];
  for (const dir of pathEnv.split(sep).filter(Boolean)) {
    for (const name of names) candidates.push(join(dir, name));
  }
  const home = homedir();
  if (isWin) {
    candidates.push(join(home, 'AppData', 'Roaming', 'npm', 'codex.cmd'));
    candidates.push(join(home, '.cargo', 'bin', 'codex.exe'));
  } else {
    candidates.push('/opt/homebrew/bin/codex', '/usr/local/bin/codex', join(home, '.local', 'bin', 'codex'), join(home, '.cargo', 'bin', 'codex'));
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return '';
}

function readCodexVersion(binPath) {
  try {
    const out = execFileSync(binPath, ['--version'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
    const m = String(out || '').match(/(\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?)/);
    return m ? m[1] : sanitizeText(out, 32);
  } catch {
    return '';
  }
}

function resolveEffectiveCodexConfig(codexConfig) {
  return codexConfig && typeof codexConfig === 'object' ? codexConfig : loadBridgeConfig().codex;
}

function spawnCodexAppServer(binPath, codexConfig) {
  const cfg = resolveEffectiveCodexConfig(codexConfig);
  const args = ['app-server'];
  if (cfg.disableMemories !== false) args.push('-c', 'features.memories=false');
  if (cfg.disableHistory !== false) args.push('-c', 'history.persistence="none"');
  if (cfg.disableNotify !== false) args.push('-c', 'notify=[]');
  if (process.platform === 'win32') {
    args.push('-c', 'windows.sandbox="unelevated"');
  }
  const customHome = typeof cfg.codexHome === 'string' ? cfg.codexHome.trim() : '';
  const env = customHome
    ? { ...process.env, CODEX_HOME: customHome, CODEX_SQLITE_HOME: customHome }
    : process.env;
  return spawn(binPath, args, {
    env,
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe']
  });
}

function mapPermissionToSandbox(permission) {
  if (permission === 'full-access') return 'danger-full-access';
  if (permission === 'workspace-write' || permission === 'workspace-exec') return 'workspace-write';
  return 'read-only';
}

function normalizeRelPath(cwd, rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return '';
  const clean = rawPath.trim();
  const abs = isAbsolute(clean) ? resolve(clean) : resolve(cwd, clean);
  const rel = relative(cwd, abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return '';
  return rel;
}

function countPatchDiff(diffText) {
  let added = 0;
  let removed = 0;
  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

function extractUsageObj(src) {
  if (!src || typeof src !== 'object') return null;
  const inputTokens = Math.max(0, Number(src.inputTokens ?? src.input_tokens ?? 0) || 0);
  const outputTokens = Math.max(0, Number(src.outputTokens ?? src.output_tokens ?? 0) || 0);
  const cachedInputTokens = Math.max(0, Number(src.cachedInputTokens ?? src.cached_input_tokens ?? 0) || 0);
  const totalTokens = Math.max(0, Number(src.totalTokens ?? src.total_tokens ?? (inputTokens + outputTokens)) || 0);
  return { inputTokens, outputTokens, cachedInputTokens, totalTokens };
}

function subtractUsage(tot, base) {
  if (!base) return tot;
  const inputTokens = Math.max(0, tot.inputTokens - base.inputTokens);
  const outputTokens = Math.max(0, tot.outputTokens - base.outputTokens);
  const cachedInputTokens = Math.max(0, tot.cachedInputTokens - base.cachedInputTokens);
  const totalTokens = Math.max(inputTokens + outputTokens, tot.totalTokens - base.totalTokens);
  return { inputTokens, outputTokens, cachedInputTokens, totalTokens };
}

function normalizeCollabStatus(rawStatus) {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
  if (s === 'aborted' || s === 'interrupted' || s === 'cancelled' || s === 'canceled' || s === 'shutdown') return 'aborted';
  if (s === 'timeout' || s === 'timed_out') return 'timeout';
  if (s === 'pending_init' || s === 'starting' || s === 'queued') return 'starting';
  return 'running';
}

function extractUserInputQuestion(rpcId, params) {
  const qs = Array.isArray(params?.questions) ? params.questions : [];
  const first = qs[0] && typeof qs[0] === 'object' ? qs[0] : {};
  const questionId = typeof first.id === 'string' && first.id.trim() ? first.id.trim() : String(rpcId);
  const header = sanitizeText(first.header || '', 80);
  const qText = sanitizeText(first.question || params?.prompt || params?.message || 'Codex requested input', 320);
  const prompt = header && !qText.startsWith(header) ? `${header}: ${qText}` : qText;
  const options = Array.isArray(first.options)
    ? first.options
      .map(o => sanitizeText(typeof o === 'string' ? o : (o?.label || o?.value || ''), 80))
      .filter(Boolean)
      .slice(0, 6)
    : [];
  return { questionId, prompt, options };
}

export async function probeCodexDriver(codexConfig) {
  const cfg = resolveEffectiveCodexConfig(codexConfig);
  const binPath = resolveCodexBinary();
  if (!binPath) {
    return { available: false, error: 'Codex CLI not found in PATH', models: [] };
  }
  const version = readCodexVersion(binPath);

  return await new Promise(resolveProbe => {
    const child = spawnCodexAppServer(binPath, cfg);
    let settled = false;
    let modelList = [];
    let defaultModel = '';
    let defaultEffort = '';
    let gotModels = false;
    let gotConfig = false;

    const finish = payload => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      resolveProbe(payload);
    };

    const timer = setTimeout(() => {
      finish({
        available: modelList.length > 0,
        version,
        defaultModel,
        defaultEffort,
        models: modelList,
        ...(modelList.length === 0 ? { error: 'Codex app-server probe timed out' } : {})
      });
    }, 3000);
    timer.unref?.();

    const writeRpc = obj => {
      if (settled || !child.stdin.writable) return;
      try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n', 'utf8'); } catch {}
    };

    const maybeDone = () => {
      if (!gotModels || !gotConfig) return;
      if (!defaultModel && modelList.length > 0) defaultModel = modelList[0].model;
      finish({ available: true, version, defaultModel, defaultEffort, models: modelList });
    };

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      if (!line.trim() || settled) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === 1 && !msg.error) {
        writeRpc({ method: 'initialized', params: {} });
        writeRpc({ id: 2, method: 'model/list', params: { limit: 100 } });
        writeRpc({ id: 3, method: 'config/read', params: { includeLayers: false } });
      } else if (msg.id === 2) {
        gotModels = true;
        const rows = Array.isArray(msg.result?.data)
          ? msg.result.data
          : (Array.isArray(msg.result?.models) ? msg.result.models : []);
        modelList = rows
          .filter(m => m && typeof (m.model || m.id) === 'string')
          .slice(0, 64)
          .map(m => {
            const slug = String(m.model || m.id).trim();
            if (m.isDefault && !defaultModel) defaultModel = slug;
            const efforts = Array.isArray(m.supportedReasoningEfforts)
              ? m.supportedReasoningEfforts
                .map(e => (typeof e === 'string' ? e : e?.reasoningEffort))
                .filter(e => typeof e === 'string' && VALID_EFFORTS.has(e))
              : [];
            const modalities = Array.isArray(m.inputModalities)
              ? m.inputModalities.map(v => String(v || '').trim().toLowerCase()).filter(Boolean)
              : [];
            return {
              model: slug,
              ...(typeof m.displayName === 'string' && m.displayName.trim() ? { displayName: sanitizeText(m.displayName, 80) } : {}),
              ...(typeof m.description === 'string' && m.description.trim() ? { description: sanitizeText(m.description, 200) } : {}),
              ...(efforts.length > 0 ? { supportedEfforts: efforts } : {}),
              ...(typeof m.defaultReasoningEffort === 'string' && VALID_EFFORTS.has(m.defaultReasoningEffort) ? { defaultEffort: m.defaultReasoningEffort } : {}),
              ...(modalities.length > 0 ? { inputModalities: modalities, supportsImages: modalities.includes('image') } : {})
            };
          });
        maybeDone();
      } else if (msg.id === 3) {
        gotConfig = true;
        const cfg = msg.result?.config || msg.result || {};
        if (typeof cfg.model === 'string' && cfg.model.trim()) defaultModel = cfg.model.trim();
        const eff = typeof cfg.model_reasoning_effort === 'string' ? cfg.model_reasoning_effort.trim() : '';
        if (VALID_EFFORTS.has(eff)) defaultEffort = eff;
        maybeDone();
      }
    });

    child.on('error', err => finish({ available: false, error: `Codex spawn error: ${err.message}`, models: [] }));
    child.on('close', () => {
      if (!settled) {
        finish({
          available: modelList.length > 0,
          version,
          defaultModel,
          defaultEffort,
          models: modelList,
          ...(modelList.length === 0 ? { error: 'Codex app-server exited before probe completed' } : {})
        });
      }
    });

    writeRpc({ id: 1, method: 'initialize', params: { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } } });
  });
}

export async function deleteCodexSessions(rawIds, codexConfig) {
  const cfg = resolveEffectiveCodexConfig(codexConfig);
  const policy = cfg.cleanupPolicy || 'archive-and-delete';
  const ids = [...new Set(
    (Array.isArray(rawIds) ? rawIds : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(id => id && SESSION_ID_RE.test(id))
  )].slice(0, 64);

  if (ids.length === 0 || policy === 'keep') {
    return { ok: true, deleted: [], notFound: [], failed: [] };
  }

  const binPath = resolveCodexBinary();
  if (!binPath) return { ok: false, deleted: [], notFound: [], failed: ids };

  const archiveOnly = policy === 'archive-only';

  return await new Promise(resolveDel => {
    const child = spawnCodexAppServer(binPath, cfg);
    let settled = false;
    let seq = 1;
    let idx = 0;
    let currentId = '';
    let phase = 'archive';
    let currentArchived = false;
    let deleteSupported = !archiveOnly;
    const deleted = [];
    const notFound = [];
    const failed = [];

    const finish = ok => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch {}
      try { child.kill('SIGTERM'); } catch {}
      resolveDel({ ok, deleted, notFound, failed });
    };

    const timer = setTimeout(() => {
      for (let i = idx; i < ids.length; i++) {
        if (!deleted.includes(ids[i]) && !notFound.includes(ids[i]) && !failed.includes(ids[i])) failed.push(ids[i]);
      }
      finish(failed.length === 0);
    }, 8000);
    timer.unref?.();

    const writeRpc = obj => {
      if (settled || !child.stdin.writable) return;
      try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n', 'utf8'); } catch {}
    };

    const advance = () => {
      idx += 1;
      sendNext();
    };

    const sendNext = () => {
      if (idx >= ids.length) {
        finish(failed.length === 0);
        return;
      }
      currentId = ids[idx];
      currentArchived = false;
      phase = 'archive';
      seq += 1;
      writeRpc({ id: seq, method: 'thread/archive', params: { threadId: currentId } });
    };

    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      if (!line.trim() || settled) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === 1) {
        if (msg.error) { failed.push(...ids); finish(false); return; }
        writeRpc({ method: 'initialized', params: {} });
        sendNext();
        return;
      }
      if (msg.id === seq && currentId) {
        const errCode = Number(msg.error?.code);
        const errMsg = String(msg.error?.message || '').toLowerCase();
        const isNotFound = errMsg.includes('not found') || errMsg.includes('does not exist') || errMsg.includes('no such');
        const isUnknownMethod = errCode === -32601 || errMsg.includes('method not found') || errMsg.includes('unknown method');

        if (phase === 'archive') {
          if (!msg.error || errMsg.includes('already archived')) {
            currentArchived = true;
          } else if (isNotFound) {
            notFound.push(currentId);
            advance();
            return;
          }
          if (!deleteSupported) {
            if (currentArchived) deleted.push(currentId);
            else failed.push(currentId);
            advance();
            return;
          }
          phase = 'delete';
          seq += 1;
          writeRpc({ id: seq, method: 'thread/delete', params: { threadId: currentId } });
          return;
        }

        // phase === 'delete' (never deletes the AGY-Powertools section itself)
        if (!msg.error) {
          deleted.push(currentId);
          advance();
          return;
        }
        if (isUnknownMethod) {
          deleteSupported = false;
          if (currentArchived) deleted.push(currentId);
          else failed.push(currentId);
          advance();
          return;
        }
        if (isNotFound) {
          if (currentArchived) deleted.push(currentId);
          else notFound.push(currentId);
        } else {
          failed.push(currentId);
        }
        advance();
      }
    });

    child.on('error', () => { failed.push(...ids.slice(idx)); finish(false); });
    child.on('close', () => {
      if (!settled) {
        for (let i = idx; i < ids.length; i++) {
          if (!deleted.includes(ids[i]) && !notFound.includes(ids[i]) && !failed.includes(ids[i])) failed.push(ids[i]);
        }
        finish(failed.length === 0);
      }
    });

    writeRpc({ id: 1, method: 'initialize', params: { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } } });
  });
}

export async function runCodexDriver(req, stdinRl, emit, codexConfig) {
  const cfg = resolveEffectiveCodexConfig(codexConfig);
  const binPath = resolveCodexBinary();
  if (!binPath) {
    emit({ type: 'error', code: 'codex-not-found', message: 'Codex CLI not found in PATH' });
    process.exit(1);
  }

  const sessionPrefix = typeof req.sessionPrefix === 'string' ? req.sessionPrefix : '';
  const modelPrefix = typeof req.modelPrefix === 'string' ? req.modelPrefix : '';
  const formatSid = tid => (tid ? `${sessionPrefix}${tid}` : '');
  const formatModel = m => (m && m !== 'default' ? `${modelPrefix}${m}` : `${modelPrefix}default`);

  const cwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : process.cwd();
  const promptText = req.systemPrompt ? `${req.systemPrompt}\n\n${req.prompt}` : String(req.prompt || '');
  let initialTurnInput;
  try {
    initialTurnInput = buildCodexUserInput(promptText, req.images, cwd);
  } catch (err) {
    emit({ type: 'error', code: err?.code || 'invalid-image', message: sanitizeText(err?.message || String(err), 1000) });
    process.exitCode = 1;
    return;
  }
  const requestedModel = (typeof req.model === 'string' && req.model.trim() && req.model.trim() !== 'default')
    ? req.model.trim()
    : '';
  const effort = (typeof req.reasoningEffort === 'string' && VALID_EFFORTS.has(req.reasoningEffort.trim()))
    ? req.reasoningEffort.trim()
    : '';
  const sandbox = mapPermissionToSandbox(req.permission || 'read-only');
  const ephemeral = req.ephemeral === true;
  const nestedAgentsEnabled = req.nestedAgents === true;
  const autoArchive = !ephemeral && cfg.autoArchiveOnComplete === true;
  const targetSectionName = ephemeral ? '' : (typeof cfg.sectionName === 'string' ? cfg.sectionName.trim() : '');

  let rootThreadId = (!ephemeral && typeof req.sessionId === 'string' && SESSION_ID_RE.test(req.sessionId.trim()))
    ? req.sessionId.trim()
    : '';
  const isResuming = Boolean(rootThreadId);
  let activeModel = requestedModel || 'default';
  let activeTurnId = '';
  let contextWindow = 0;
  let usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 };
  let lastUsage = null;
  let baselineUsage = null;
  let fullText = '';
  let reasoningBuf = '';
  let agentMsgCount = 0;
  let rpcSeq = 0;
  let initReqId = 0;
  let unarchiveReqId = 0;
  let retriedAfterUnarchive = false;
  let threadReqId = 0;
  let turnReqId = 0;
  let sectionListReqId = 0;
  let sectionCreateReqId = 0;
  let archiveReqId = 0;
  let archiving = false;
  let archiveTimer = null;
  let archivedOnDone = false;
  let pendingFinalText = '';
  let finished = false;
  const queuedSteers = [];
  const pendingQuestions = new Map();
  const seenToolIds = new Set();
  const childReasoningBufs = new Map();

  const child = spawnCodexAppServer(binPath, cfg);

  const writeRpc = obj => {
    if (finished || !child.stdin || child.stdin.destroyed) return false;
    try {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n', 'utf8');
      return true;
    } catch {
      return false;
    }
  };

  const flushReasoning = () => {
    if (!reasoningBuf.trim()) return;
    emit({ type: 'thinking', text: reasoningBuf.trim().slice(0, 4000) });
    reasoningBuf = '';
  };

  const flushChildReasoning = cid => {
    const text = (childReasoningBufs.get(cid) || '').trim();
    if (!text) return;
    childReasoningBufs.delete(cid);
    emit({ type: 'thinking', childId: cid, text: text.slice(0, 4000) });
  };

  const sendThreadResume = () => {
    threadReqId = ++rpcSeq;
    writeRpc({
      id: threadReqId,
      method: 'thread/resume',
      params: {
        threadId: rootThreadId,
        excludeTurns: true,
        cwd,
        sandbox,
        approvalPolicy: 'never',
        ...(requestedModel ? { model: requestedModel } : {})
      }
    });
  };

  const sendSteerToCodex = steerMsg => {
    const label = steerMsg.source === 'user' ? '[User Guidance]' : '[Parent Guidance]';
    const body = `${label} ${String(steerMsg.message || '').trim()}`;
    if (!rootThreadId || !activeTurnId) {
      queuedSteers.push(steerMsg);
      return;
    }
    let steerInput = [{ type: 'text', text: body }];
    if (Array.isArray(steerMsg.images) && steerMsg.images.length > 0) {
      try {
        steerInput = buildCodexUserInput(body, steerMsg.images, cwd);
      } catch {}
    }
    writeRpc({
      id: ++rpcSeq,
      method: 'turn/steer',
      params: {
        threadId: rootThreadId,
        expectedTurnId: activeTurnId,
        input: steerInput
      }
    });
  };

  const flushQueuedSteers = () => {
    if (!rootThreadId || !activeTurnId || queuedSteers.length === 0) return;
    while (queuedSteers.length > 0) sendSteerToCodex(queuedSteers.shift());
  };

  const emitDoneAndExit = () => {
    if (finished) return;
    finished = true;
    clearTimeout(archiveTimer);
    for (const cid of [...childReasoningBufs.keys()]) flushChildReasoning(cid);
    const resumeCmd = !ephemeral && rootThreadId
      ? (archivedOnDone ? `codex unarchive ${rootThreadId} && codex resume ${rootThreadId}` : `codex resume ${rootThreadId}`)
      : '';
    emit({
      type: 'done',
      text: pendingFinalText,
      ...(!ephemeral && rootThreadId ? { sessionId: formatSid(rootThreadId), resumeCommand: resumeCmd } : {}),
      model: formatModel(activeModel),
      ...(contextWindow > 0 ? { contextWindow } : {}),
      usage,
      ...(lastUsage ? { lastUsage } : {})
    });
    try { stdinRl?.close(); } catch {}
    try { child.stdin?.end(); } catch {}
    try { child.kill('SIGTERM'); } catch {}
    process.exit(0);
  };

  const finishSuccess = finalOverride => {
    if (finished || archiving) return;
    flushReasoning();
    pendingFinalText = (typeof finalOverride === 'string' && finalOverride.trim())
      ? finalOverride.trim()
      : fullText.trim();
    if (autoArchive && rootThreadId) {
      archiving = true;
      archiveReqId = ++rpcSeq;
      if (writeRpc({ id: archiveReqId, method: 'thread/archive', params: { threadId: rootThreadId } })) {
        archiveTimer = setTimeout(() => emitDoneAndExit(), 1500);
        archiveTimer.unref?.();
        return;
      }
    }
    emitDoneAndExit();
  };

  const finishError = (code, message) => {
    if (finished) return;
    finished = true;
    clearTimeout(archiveTimer);
    if (autoArchive && rootThreadId && !archiving) {
      try {
        child.stdin?.write(JSON.stringify({ jsonrpc: '2.0', id: ++rpcSeq, method: 'thread/archive', params: { threadId: rootThreadId } }) + '\n', 'utf8');
      } catch {}
    }
    emit({ type: 'error', code: code || 'codex-app-server-error', message: sanitizeText(message || 'Codex app-server failed', 2000) });
    try { stdinRl?.close(); } catch {}
    try { child.stdin?.end(); } catch {}
    setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      process.exit(1);
    }, autoArchive && rootThreadId ? 120 : 0).unref?.();
  };

  const onHostSignal = () => {
    if (finished) return;
    if (rootThreadId && activeTurnId) {
      writeRpc({ id: ++rpcSeq, method: 'turn/interrupt', params: { threadId: rootThreadId, turnId: activeTurnId } });
    }
    if (autoArchive && rootThreadId && !archiving) {
      writeRpc({ id: ++rpcSeq, method: 'thread/archive', params: { threadId: rootThreadId } });
    }
    setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      process.exit(130);
    }, 200).unref?.();
  };
  process.once('SIGTERM', onHostSignal);
  process.once('SIGINT', onHostSignal);

  if (stdinRl) {
    stdinRl.on('line', line => {
      if (!line.trim() || finished) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'steer' && typeof msg.message === 'string' && msg.message.trim()) {
        sendSteerToCodex(msg);
        return;
      }
      if (msg.type === 'question_reply') {
        const key = String(msg.requestId || '');
        const pending = pendingQuestions.get(key) || (pendingQuestions.size === 1 ? [...pendingQuestions.values()][0] : null);
        if (!pending) return;
        pendingQuestions.delete(pending.key);
        const answerText = (msg.answered === true && typeof msg.answer === 'string' && msg.answer.trim())
          ? msg.answer.trim()
          : '';
        const payload = answerText
          ? { answers: { [pending.questionId]: { answers: [answerText] } } }
          : { answers: {} };
        writeRpc({ id: pending.rpcId, result: payload });
      }
    });
  }

  let stderrBuf = '';
  child.stderr?.setEncoding('utf8').on('data', chunk => {
    stderrBuf = (stderrBuf + chunk).slice(-4000);
  });

  const emitToolEvent = (item, itemType, itemId, completed, childId = '') => {
    const scope = childId ? { childId } : {};
    if (itemType === 'commandExecution') {
      if (!completed) {
        if (!childId) seenToolIds.add(itemId);
        emit({ type: 'tool_start', ...scope, id: itemId, name: 'shell', path: '' });
      } else {
        const ok = item.status !== 'failed' && item.status !== 'declined' && (item.exitCode === undefined || item.exitCode === 0);
        emit({
          type: 'tool_end',
          ...scope,
          id: itemId,
          name: 'shell',
          ok,
          output: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.slice(0, 2000) : ''
        });
      }
      return true;
    }
    if (itemType === 'fileChange') {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const firstPath = normalizeRelPath(cwd, changes[0]?.path || item.path || '');
      if (!completed) {
        if (!childId) seenToolIds.add(itemId);
        emit({ type: 'tool_start', ...scope, id: itemId, name: 'edit_file', ...(firstPath ? { path: firstPath } : {}) });
      } else {
        const ok = item.status !== 'failed' && item.status !== 'declined';
        if (changes.length > 0) {
          for (let i = 0; i < changes.length; i++) {
            const ch = changes[i];
            const rel = normalizeRelPath(cwd, ch?.path || '');
            const { added, removed } = countPatchDiff(ch?.diff || '');
            emit({
              type: 'tool_end',
              ...scope,
              id: i === 0 ? itemId : `${itemId}_${i}`,
              name: 'edit_file',
              ok,
              ...(rel ? { path: rel } : {}),
              added,
              removed
            });
          }
        } else {
          emit({ type: 'tool_end', ...scope, id: itemId, name: 'edit_file', ok, ...(firstPath ? { path: firstPath } : {}) });
        }
      }
      return true;
    }
    if (itemType === 'mcpToolCall' || itemType === 'webSearch') {
      const name = itemType === 'webSearch' ? 'web_search' : sanitizeText(item.tool || item.name || 'mcp_tool', 64);
      if (!completed) {
        if (!childId) seenToolIds.add(itemId);
        emit({ type: 'tool_start', ...scope, id: itemId, name });
      } else {
        const ok = item.status !== 'failed' && !item.error;
        emit({ type: 'tool_end', ...scope, id: itemId, name, ok });
      }
      return true;
    }
    return false;
  };

  const outRl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  outRl.on('line', line => {
    if (!line.trim() || finished) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    // 1. Server requests
    if (msg.id !== undefined && msg.id !== null && typeof msg.method === 'string') {
      if (msg.method === 'item/tool/requestUserInput' || msg.method === 'tool/requestUserInput') {
        if (req.steering === true) {
          const q = extractUserInputQuestion(msg.id, msg.params || {});
          const key = String(msg.id);
          pendingQuestions.set(key, { key, rpcId: msg.id, questionId: q.questionId });
          emit({ type: 'question', requestId: key, question: q.prompt, options: q.options, waitMs: 180_000 });
          return;
        }
        writeRpc({ id: msg.id, result: { answers: {} } });
        return;
      }
      if (msg.method === 'mcpServer/elicitation/request') {
        writeRpc({ id: msg.id, result: { action: 'decline', content: null } });
        return;
      }
      if (msg.method === 'item/permissions/requestApproval') {
        writeRpc({ id: msg.id, result: { permissions: {} } });
        return;
      }
      writeRpc({ id: msg.id, result: { decision: 'decline' } });
      return;
    }

    // 2. RPC responses
    if (msg.id !== undefined && msg.id !== null && msg.method === undefined) {
      if (archiving && msg.id === archiveReqId) {
        if (!msg.error) archivedOnDone = true;
        emitDoneAndExit();
        return;
      }
      if (msg.error) {
        if (msg.id === threadReqId && isResuming && rootThreadId && !retriedAfterUnarchive && /archived/i.test(String(msg.error.message || ''))) {
          retriedAfterUnarchive = true;
          unarchiveReqId = ++rpcSeq;
          writeRpc({ id: unarchiveReqId, method: 'thread/unarchive', params: { threadId: rootThreadId } });
          return;
        }
        if (msg.id === initReqId || msg.id === unarchiveReqId || msg.id === threadReqId || msg.id === turnReqId) {
          finishError('codex-rpc-error', msg.error.message || 'Codex app-server RPC error');
        }
        return;
      }
      if (msg.id === initReqId) {
        writeRpc({ method: 'initialized', params: {} });
        if (rootThreadId) {
          sendThreadResume();
        } else {
          threadReqId = ++rpcSeq;
          writeRpc({
            id: threadReqId,
            method: 'thread/start',
            params: {
              cwd,
              sandbox,
              approvalPolicy: 'never',
              ephemeral,
              serviceName: 'agy_powertools_mods_agent_direct',
              ...(requestedModel ? { model: requestedModel } : {})
            }
          });
        }
        return;
      }
      if (msg.id === unarchiveReqId) {
        sendThreadResume();
        return;
      }
      if (msg.id === threadReqId) {
        const threadObj = msg.result?.thread;
        const tid = threadObj?.id || msg.result?.threadId || rootThreadId;
        if (tid) rootThreadId = String(tid);
        if (typeof threadObj?.model === 'string' && threadObj.model.trim()) activeModel = threadObj.model.trim();
        emit({
          type: 'init',
          ...(!ephemeral && rootThreadId ? { sessionId: formatSid(rootThreadId) } : {}),
          model: formatModel(activeModel)
        });
        emit({ type: 'phase', phase: 'thinking' });
        if (targetSectionName && rootThreadId) {
          sectionListReqId = ++rpcSeq;
          writeRpc({ id: sectionListReqId, method: 'threadSection/list', params: { limit: 100 } });
        }
        turnReqId = ++rpcSeq;
        writeRpc({
          id: turnReqId,
          method: 'turn/start',
          params: {
            threadId: rootThreadId,
            input: initialTurnInput,
            ...(effort ? { effort } : {})
          }
        });
        return;
      }
      if (msg.id === sectionListReqId && targetSectionName && rootThreadId) {
        const rows = Array.isArray(msg.result?.sections)
          ? msg.result.sections
          : (Array.isArray(msg.result?.data) ? msg.result.data : []);
        const want = targetSectionName.toLowerCase();
        const found = rows.find(s => typeof s?.name === 'string' && s.name.trim().toLowerCase() === want && typeof s?.id === 'string' && s.id.trim());
        if (found) {
          writeRpc({ id: ++rpcSeq, method: 'thread/section/move', params: { threadId: rootThreadId, sectionId: found.id.trim() } });
        } else {
          sectionCreateReqId = ++rpcSeq;
          writeRpc({ id: sectionCreateReqId, method: 'threadSection/create', params: { name: targetSectionName } });
        }
        return;
      }
      if (msg.id === sectionCreateReqId && rootThreadId) {
        const sid = msg.result?.section?.id || msg.result?.id || '';
        if (typeof sid === 'string' && sid.trim()) {
          writeRpc({ id: ++rpcSeq, method: 'thread/section/move', params: { threadId: rootThreadId, sectionId: sid.trim() } });
        }
        return;
      }
      if (msg.id === turnReqId) {
        const tid = msg.result?.turn?.id || msg.result?.turnId || '';
        if (tid) {
          activeTurnId = String(tid);
          flushQueuedSteers();
        }
      }
      return;
    }

    // 3. Server notifications
    const method = String(msg.method || '');
    const p = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const evtThreadId = String(p.threadId || p.thread?.id || '').trim();
    const isChildThread = Boolean(rootThreadId && evtThreadId && evtThreadId !== rootThreadId && SESSION_ID_RE.test(evtThreadId));

    // Nested child thread routing (only when host explicitly negotiates nestedAgents: true)
    if (isChildThread) {
      if (!nestedAgentsEnabled) return;
      const cid = evtThreadId;
      if (method === 'thread/started') {
        const tObj = p.thread || {};
        const subSrc = tObj.source?.subAgent?.thread_spawn || tObj.source?.subagent?.thread_spawn || {};
        emit({
          type: 'child_agent',
          childId: cid,
          ...(typeof subSrc.agent_nickname === 'string' && subSrc.agent_nickname.trim() ? { nickname: subSrc.agent_nickname.trim() } : {}),
          ...(typeof subSrc.agent_role === 'string' && subSrc.agent_role.trim() ? { role: subSrc.agent_role.trim() } : {}),
          ...(typeof subSrc.agent_path === 'string' && subSrc.agent_path.trim() ? { path: subSrc.agent_path.trim() } : {}),
          ...(typeof tObj.model === 'string' && tObj.model.trim() ? { model: tObj.model.trim() } : {}),
          status: 'running'
        });
        return;
      }
      if (method === 'model/rerouted') {
        const nextModel = String(p.toModel || p.model || '').trim();
        if (nextModel) emit({ type: 'child_agent', childId: cid, model: nextModel });
        return;
      }
      if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
        const d = typeof p.delta === 'string' ? p.delta : (typeof p.text === 'string' ? p.text : '');
        if (d) childReasoningBufs.set(cid, (childReasoningBufs.get(cid) || '') + d);
        return;
      }
      if (method === 'item/agentMessage/delta') {
        flushChildReasoning(cid);
        const d = typeof p.delta === 'string' ? p.delta : (typeof p.text === 'string' ? p.text : '');
        if (d) emit({ type: 'delta', childId: cid, text: d });
        return;
      }
      if (method === 'thread/tokenUsage/updated') {
        const tu = p.tokenUsage || p;
        const tot = extractUsageObj(tu.total || tu);
        const cw = Number(tu.modelContextWindow ?? tu.model_context_window ?? p.modelContextWindow ?? 0);
        if (tot) {
          emit({
            type: 'usage',
            childId: cid,
            ...tot,
            ...(Number.isFinite(cw) && cw >= 1024 ? { contextWindow: Math.floor(cw) } : {})
          });
        }
        return;
      }
      if (method === 'item/started' || method === 'item/completed') {
        const completed = method === 'item/completed';
        const item = p.item && typeof p.item === 'object' ? p.item : p;
        const itemType = String(item.type || '');
        const itemId = String(item.id || p.itemId || `citem_${cid}`);
        if (itemType !== 'agentMessage') flushChildReasoning(cid);
        emitToolEvent(item, itemType, itemId, completed, cid);
        return;
      }
      if (method === 'turn/completed') {
        flushChildReasoning(cid);
        const turnObj = p.turn && typeof p.turn === 'object' ? p.turn : p;
        const st = normalizeCollabStatus(turnObj.status || 'completed');
        emit({ type: 'child_agent', childId: cid, status: st });
        return;
      }
      return;
    }

    // Root thread notifications
    if (method === 'thread/started') {
      if (p.thread?.id && !rootThreadId) rootThreadId = String(p.thread.id);
      if (typeof p.thread?.model === 'string' && p.thread.model.trim()) activeModel = p.thread.model.trim();
      return;
    }
    if (method === 'turn/started') {
      const tid = p.turn?.id || p.turnId || '';
      if (tid) {
        activeTurnId = String(tid);
        flushQueuedSteers();
      }
      return;
    }
    if (method === 'model/rerouted') {
      const nextModel = String(p.toModel || p.model || '').trim();
      if (nextModel) activeModel = nextModel;
      return;
    }
    if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
      const d = typeof p.delta === 'string' ? p.delta : (typeof p.text === 'string' ? p.text : '');
      if (d) reasoningBuf += d;
      return;
    }
    if (method === 'item/agentMessage/delta') {
      flushReasoning();
      const d = typeof p.delta === 'string' ? p.delta : (typeof p.text === 'string' ? p.text : '');
      if (d) {
        fullText += d;
        emit({ type: 'delta', text: d, model: formatModel(activeModel) });
      }
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const tu = p.tokenUsage || p;
      const rawTotal = extractUsageObj(tu.total || tu) || { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 };
      const rawLast = extractUsageObj(tu.last);
      const cw = Number(tu.modelContextWindow ?? tu.model_context_window ?? p.modelContextWindow ?? 0);
      if (Number.isFinite(cw) && cw >= 1024) contextWindow = Math.floor(cw);
      const noTurnActivityYet = !activeTurnId || (fullText.length === 0 && reasoningBuf.length === 0 && seenToolIds.size === 0 && agentMsgCount === 0);
      if (isResuming && baselineUsage === null && noTurnActivityYet && (!rawLast || rawTotal.totalTokens === rawLast.totalTokens || !activeTurnId)) {
        baselineUsage = rawTotal;
        return;
      }
      if (isResuming && baselineUsage === null) {
        if (rawLast && rawTotal.totalTokens > rawLast.totalTokens) {
          baselineUsage = subtractUsage(rawTotal, rawLast);
        } else {
          baselineUsage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, totalTokens: 0 };
        }
      }
      if (rawLast) lastUsage = rawLast;
      usage = isResuming ? subtractUsage(rawTotal, baselineUsage) : rawTotal;
      emit({
        type: 'usage',
        ...usage,
        ...(lastUsage ? { lastUsage } : {}),
        ...(contextWindow > 0 ? { contextWindow } : {}),
        model: formatModel(activeModel)
      });
      return;
    }
    if (method === 'item/started' || method === 'item/completed') {
      const completed = method === 'item/completed';
      const item = p.item && typeof p.item === 'object' ? p.item : p;
      const itemType = String(item.type || '');
      const itemId = String(item.id || p.itemId || `item_${seenToolIds.size + 1}`);

      if (itemType === 'agentMessage') {
        if (!completed) {
          agentMsgCount += 1;
          if (fullText.length > 0 && !fullText.endsWith('\n')) {
            fullText += '\n\n';
            emit({ type: 'delta', text: '\n\n', model: formatModel(activeModel) });
          }
          return;
        }
        const finalMsg = typeof item.text === 'string'
          ? item.text
          : (Array.isArray(item.content) ? item.content.map(c => c?.text || '').join('') : '');
        if (finalMsg && (fullText.length === 0 || (agentMsgCount <= 1 && finalMsg.length > fullText.length))) {
          fullText = finalMsg;
        }
        return;
      }
      if (itemType === 'collabAgentToolCall') {
        flushReasoning();
        if (!nestedAgentsEnabled) {
          const toolName = sanitizeText(item.tool || 'subagent', 64) || 'subagent';
          if (!completed) {
            seenToolIds.add(itemId);
            emit({ type: 'tool_start', id: itemId, name: toolName });
          } else {
            const ok = item.status !== 'failed' && item.status !== 'error';
            emit({ type: 'tool_end', id: itemId, name: toolName, ok });
          }
          return;
        }
        const receivers = Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : [];
        const states = item.agentsStates && typeof item.agentsStates === 'object' ? item.agentsStates : {};
        const childIds = [...new Set([...receivers, ...Object.keys(states)])].filter(id => typeof id === 'string' && SESSION_ID_RE.test(id));
        for (const cid of childIds) {
          const stObj = states[cid] && typeof states[cid] === 'object' ? states[cid] : {};
          const st = normalizeCollabStatus(stObj.status || (completed ? 'completed' : 'running'));
          emit({
            type: 'child_agent',
            childId: cid,
            ...(typeof item.model === 'string' && item.model.trim() ? { model: item.model.trim() } : {}),
            ...(typeof item.reasoningEffort === 'string' && VALID_EFFORTS.has(item.reasoningEffort) ? { reasoningEffort: item.reasoningEffort } : {}),
            ...(typeof item.prompt === 'string' && item.prompt.trim() ? { prompt: sanitizeText(item.prompt, 320) } : {}),
            status: st,
            ...(typeof stObj.message === 'string' && stObj.message.trim() ? { summary: sanitizeText(stObj.message, 500) } : {})
          });
        }
        return;
      }
      if (itemType === 'subAgentActivity') {
        flushReasoning();
        if (!nestedAgentsEnabled) return;
        const cid = typeof item.agentThreadId === 'string' ? item.agentThreadId.trim() : '';
        if (cid && SESSION_ID_RE.test(cid)) {
          const pathLeaf = typeof item.agentPath === 'string' ? item.agentPath.trim().split('/').filter(Boolean).pop() : '';
          emit({
            type: 'child_agent',
            childId: cid,
            ...(pathLeaf ? { nickname: pathLeaf } : {}),
            ...(typeof item.agentPath === 'string' && item.agentPath.trim() ? { path: item.agentPath.trim() } : {}),
            ...(typeof item.model === 'string' && item.model.trim() ? { model: item.model.trim() } : {}),
            ...(typeof item.reasoningEffort === 'string' && VALID_EFFORTS.has(item.reasoningEffort) ? { reasoningEffort: item.reasoningEffort } : {}),
            status: completed ? 'completed' : 'running'
          });
        }
        return;
      }
      flushReasoning();
      emitToolEvent(item, itemType, itemId, completed);
      return;
    }
    if (method === 'turn/completed') {
      const turnObj = p.turn && typeof p.turn === 'object' ? p.turn : p;
      const status = String(turnObj.status || 'completed');
      if (status === 'failed') {
        finishError('codex-turn-failed', String(turnObj.error?.message || turnObj.error || 'Codex turn failed'));
        return;
      }
      if (status === 'interrupted') {
        finishError('ABORT_ERR', 'Codex turn interrupted');
        return;
      }
      finishSuccess();
    }
  });

  child.on('error', err => finishError('codex-spawn-error', err.message));
  child.on('close', code => {
    if (archiving && !finished) {
      emitDoneAndExit();
      return;
    }
    if (!finished) {
      finishError('codex-exit', stderrBuf.trim() || `Codex app-server exited with code ${code}`);
    }
  });

  initReqId = ++rpcSeq;
  writeRpc({ id: initReqId, method: 'initialize', params: { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true } } });
}
