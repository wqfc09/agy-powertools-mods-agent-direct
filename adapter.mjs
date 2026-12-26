#!/usr/bin/env node
// Direct native-protocol companion subagent router for Agy Powertools.
// Routes `codex/*` -> Codex App Server (`drivers/codex-app.mjs`)
// and `pi/*` -> upstream Pi CLI RPC (`drivers/pi-rpc.mjs`).

import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { loadBridgeConfig } from './lib/config.mjs';
import {
  deleteCodexSessions,
  probeCodexDriver,
  runCodexDriver
} from './drivers/codex-app.mjs';
import {
  deletePiSessions,
  probePiDriver,
  runPiDriver
} from './drivers/pi-rpc.mjs';

const emit = obj => process.stdout.write(JSON.stringify(obj) + '\n');

function readStdinAll() {
  return new Promise(resolveRead => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', chunk => { raw += chunk; });
    process.stdin.on('end', () => {
      try { resolveRead(JSON.parse(raw.trim() || '{}')); } catch { resolveRead({}); }
    });
    process.stdin.on('error', () => resolveRead({}));
  });
}

function readFirstLineAndStream() {
  return new Promise(resolveFirst => {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    let resolved = false;
    const onLine = line => {
      if (!line.trim()) return;
      resolved = true;
      rl.removeListener('line', onLine);
      let req = {};
      try { req = JSON.parse(line); } catch {}
      resolveFirst({ req, rl });
    };
    rl.on('line', onLine);
    rl.once('close', () => {
      if (!resolved) {
        resolved = true;
        resolveFirst({ req: {}, rl: null });
      }
    });
  });
}

function parseRoute(req) {
  const rawSid = typeof req.sessionId === 'string' ? req.sessionId.trim() : '';
  const rawModel = typeof req.model === 'string' ? req.model.trim() : '';

  if (rawSid.startsWith('codex:')) {
    const bareModel = rawModel.startsWith('codex/') ? rawModel.slice('codex/'.length) : (rawModel === 'default' ? '' : rawModel);
    return { driver: 'codex', sessionId: rawSid.slice('codex:'.length), model: bareModel === 'default' ? '' : bareModel };
  }
  if (rawSid.startsWith('pi:')) {
    const bareModel = rawModel.startsWith('pi/') ? rawModel.slice('pi/'.length) : (rawModel === 'default' ? '' : rawModel);
    return { driver: 'pi', sessionId: rawSid.slice('pi:'.length), model: bareModel === 'default' ? '' : bareModel };
  }
  if (rawModel.startsWith('pi/')) {
    const bare = rawModel.slice('pi/'.length);
    return { driver: 'pi', sessionId: rawSid, model: bare === 'default' ? '' : bare };
  }
  if (rawModel.startsWith('codex/')) {
    const bare = rawModel.slice('codex/'.length);
    return { driver: 'codex', sessionId: rawSid, model: bare === 'default' ? '' : bare };
  }
  return { driver: 'codex', sessionId: rawSid, model: rawModel === 'default' ? '' : rawModel };
}

async function handleProbe() {
  const cfg = loadBridgeConfig();
  const [codexRes, piRes] = await Promise.all([
    cfg.codex.enabled
      ? probeCodexDriver(cfg.codex).catch(err => ({ available: false, error: err?.message || String(err), models: [] }))
      : Promise.resolve({ available: false, error: 'Codex driver disabled in config.json', models: [] }),
    cfg.pi.enabled
      ? probePiDriver().catch(err => ({ available: false, error: err?.message || String(err), models: [] }))
      : Promise.resolve({ available: false, error: 'Pi driver disabled in config.json', models: [] })
  ]);

  const models = [];
  const versions = [];
  let defaultModel = '';
  let defaultEffort = '';

  if (codexRes.available) {
    if (codexRes.version) versions.push(`codex ${codexRes.version}`);
    if (codexRes.defaultModel) defaultModel = `codex/${codexRes.defaultModel}`;
    if (codexRes.defaultEffort) defaultEffort = codexRes.defaultEffort;
    for (const m of (codexRes.models || [])) {
      const slug = typeof m === 'string' ? m : m.model;
      if (!slug) continue;
      models.push({
        ...(typeof m === 'object' ? m : {}),
        model: `codex/${slug}`,
        displayName: `Codex / ${typeof m === 'object' ? (m.displayName || slug) : slug}`
      });
    }
  }

  if (piRes.available) {
    if (piRes.version) versions.push(`pi ${piRes.version}`);
    if (!defaultModel) {
      defaultModel = piRes.defaultModel && piRes.defaultModel !== 'default'
        ? `pi/${piRes.defaultModel}`
        : 'pi/default';
    }
    models.push({
      model: 'pi/default',
      displayName: 'Pi / Default',
      description: 'Use default model configured in Pi CLI'
    });
    for (const m of (piRes.models || [])) {
      const slug = typeof m === 'string' ? m : m.model;
      if (!slug || slug === 'default') continue;
      models.push({
        ...(typeof m === 'object' ? m : {}),
        model: `pi/${slug}`,
        displayName: `Pi / ${typeof m === 'object' ? (m.displayName || slug) : slug}`
      });
    }
  }

  const available = Boolean(codexRes.available || piRes.available);
  emit({
    available,
    version: versions.join(' | ') || '0.2.0',
    ...(defaultModel ? { defaultModel } : {}),
    ...(defaultEffort ? { defaultEffort } : {}),
    models,
    ...(!available ? { error: [codexRes.error, piRes.error].filter(Boolean).join('; ') || 'Neither codex nor pi CLI found' } : {})
  });
}

async function handleDelete(req) {
  const cfg = loadBridgeConfig();
  const rawIds = Array.isArray(req.sessionIds) ? req.sessionIds : [];
  const codexIds = [];
  const piIds = [];
  const invalid = [];

  for (const raw of rawIds) {
    const id = typeof raw === 'string' ? raw.trim() : '';
    if (!id) continue;
    if (id.startsWith('codex:')) codexIds.push(id.slice('codex:'.length));
    else if (id.startsWith('pi:')) piIds.push(id.slice('pi:'.length));
    else invalid.push(id);
  }

  const deleted = [];
  const notFound = [];
  const failed = [...invalid];

  const [codexDel, piDel] = await Promise.all([
    codexIds.length > 0 ? deleteCodexSessions(codexIds, cfg.codex) : Promise.resolve({ deleted: [], notFound: [], failed: [] }),
    piIds.length > 0 ? deletePiSessions(piIds) : Promise.resolve({ deleted: [], notFound: [], failed: [] })
  ]);

  for (const id of codexDel.deleted || []) deleted.push(`codex:${id}`);
  for (const id of codexDel.notFound || []) notFound.push(`codex:${id}`);
  for (const id of codexDel.failed || []) failed.push(`codex:${id}`);
  for (const id of piDel.deleted || []) deleted.push(`pi:${id}`);
  for (const id of piDel.notFound || []) notFound.push(`pi:${id}`);
  for (const id of piDel.failed || []) failed.push(`pi:${id}`);

  emit({ ok: failed.length === 0, deleted, notFound, failed });
}

async function main() {
  const action = String(process.argv[2] || '').trim().toLowerCase();
  if (action === 'config') {
    emit(loadBridgeConfig());
    return;
  }
  if (action === 'run') {
    const cfg = loadBridgeConfig();
    const { req, rl } = await readFirstLineAndStream();
    const route = parseRoute(req);
    if (route.driver === 'pi' && !cfg.pi.enabled) {
      try { rl?.close(); } catch {}
      emit({ type: 'error', code: 'driver-disabled', message: 'Pi driver is disabled in config.json (set pi.enabled = true to enable)' });
      process.exit(1);
    }
    if (route.driver === 'codex' && !cfg.codex.enabled) {
      try { rl?.close(); } catch {}
      emit({ type: 'error', code: 'driver-disabled', message: 'Codex driver is disabled in config.json (set codex.enabled = true to enable)' });
      process.exit(1);
    }
    const driverReq = {
      ...req,
      model: route.model,
      sessionId: route.sessionId,
      sessionPrefix: `${route.driver}:`,
      modelPrefix: `${route.driver}/`
    };
    if (route.driver === 'pi') {
      await runPiDriver(driverReq, rl, emit);
    } else {
      await runCodexDriver(driverReq, rl, emit, cfg.codex);
    }
    return;
  }
  const req = await readStdinAll();
  const resolvedAction = action || String(req.action || 'probe').trim().toLowerCase();
  if (resolvedAction === 'probe') {
    await handleProbe();
    return;
  }
  if (resolvedAction === 'delete') {
    await handleDelete(req);
    return;
  }
  emit({ type: 'error', code: 'unsupported-action', message: `Unsupported action: ${resolvedAction}` });
  process.exit(1);
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch(err => {
    emit({ type: 'error', code: 'agent-direct-fatal', message: String(err?.message || err) });
    process.exit(1);
  });
}
