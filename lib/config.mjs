import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ROOT = dirname(fileURLToPath(new URL('.', import.meta.url)));

export const VALID_CLEANUP_POLICIES = Object.freeze(['delete', 'archive-and-delete', 'archive-only', 'keep']);

export const DEFAULT_CONFIG = Object.freeze({
  codex: Object.freeze({
    enabled: true,
    projectName: 'AGY-Powertools',
    sectionName: '',
    cleanupPolicy: 'delete',
    disableMemories: true,
    disableHistory: true,
    disableNotify: true,
    autoArchiveOnComplete: false,
    codexHome: ''
  }),
  pi: Object.freeze({
    enabled: true
  })
});

function sanitizeGroupName(raw, fallback) {
  if (typeof raw !== 'string') return fallback;
  const clean = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu, ' ')
    .replace(/\s*[\u00b7\u2022\u2027\u30fb]\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || /^(0|false|none|off)$/i.test(clean)) return '';
  return clean.length > 64 ? clean.slice(0, 64).trimEnd() : clean;
}

function normalizeCleanupPolicy(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'delete' || s === 'hard-delete') return 'delete';
  if (s === 'archive-and-delete') return 'archive-and-delete';
  if (s === 'archive-only' || s === 'archive') return 'archive-only';
  if (s === 'keep' || s === 'none') return 'keep';
  return DEFAULT_CONFIG.codex.cleanupPolicy;
}

function parseOptionalEnvBool(name) {
  if (process.env[name] === undefined) return undefined;
  const v = String(process.env[name]).trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return undefined;
}

export function resolveConfigPath() {
  const fromEnv = (process.env.AGY_AGENT_DIRECT_CONFIG || '').trim();
  return fromEnv || join(PLUGIN_ROOT, 'config.json');
}

// Always reads fresh from disk so editing config.json takes effect immediately
// on the next probe / run / delete call without restarting Antigravity.
export function loadBridgeConfig(explicitPath = '') {
  const configPath = explicitPath || resolveConfigPath();
  let fileCfg = {};
  if (configPath && existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fileCfg = parsed;
    } catch {
      fileCfg = {};
    }
  }

  const rawCodex = fileCfg.codex && typeof fileCfg.codex === 'object' ? fileCfg.codex : {};
  const rawPi = fileCfg.pi && typeof fileCfg.pi === 'object' ? fileCfg.pi : {};

  const projectFromFile = rawCodex.projectName !== undefined
    ? sanitizeGroupName(rawCodex.projectName, DEFAULT_CONFIG.codex.projectName)
    : DEFAULT_CONFIG.codex.projectName;
  const projectName = process.env.AGY_CODEX_PROJECT !== undefined
    ? sanitizeGroupName(process.env.AGY_CODEX_PROJECT, DEFAULT_CONFIG.codex.projectName)
    : projectFromFile;

  const sectionFromFile = rawCodex.sectionName !== undefined
    ? sanitizeGroupName(rawCodex.sectionName, DEFAULT_CONFIG.codex.sectionName)
    : DEFAULT_CONFIG.codex.sectionName;
  const sectionName = process.env.AGY_CODEX_SECTION !== undefined
    ? sanitizeGroupName(process.env.AGY_CODEX_SECTION, DEFAULT_CONFIG.codex.sectionName)
    : sectionFromFile;

  const cleanupFromFile = normalizeCleanupPolicy(rawCodex.cleanupPolicy);
  const cleanupPolicy = process.env.AGY_CODEX_CLEANUP_POLICY !== undefined
    ? normalizeCleanupPolicy(process.env.AGY_CODEX_CLEANUP_POLICY)
    : cleanupFromFile;

  const autoArchiveEnv = parseOptionalEnvBool('AGY_CODEX_AUTO_ARCHIVE');
  const autoArchiveOnComplete = autoArchiveEnv !== undefined
    ? autoArchiveEnv
    : (typeof rawCodex.autoArchiveOnComplete === 'boolean'
      ? rawCodex.autoArchiveOnComplete
      : DEFAULT_CONFIG.codex.autoArchiveOnComplete);

  const codexHomeFromFile = typeof rawCodex.codexHome === 'string' ? rawCodex.codexHome.trim() : '';
  const codexHome = process.env.AGY_CODEX_HOME !== undefined
    ? String(process.env.AGY_CODEX_HOME).trim()
    : codexHomeFromFile;

  const codexEnabledEnv = parseOptionalEnvBool('AGY_CODEX_ENABLED');
  const codexEnabled = codexEnabledEnv !== undefined
    ? codexEnabledEnv
    : (typeof rawCodex.enabled === 'boolean' ? rawCodex.enabled : DEFAULT_CONFIG.codex.enabled);

  const piEnabledEnv = parseOptionalEnvBool('AGY_PI_ENABLED');
  const piEnabled = piEnabledEnv !== undefined
    ? piEnabledEnv
    : (typeof rawPi.enabled === 'boolean' ? rawPi.enabled : DEFAULT_CONFIG.pi.enabled);

  return {
    configPath,
    codex: {
      enabled: codexEnabled,
      projectName,
      sectionName,
      cleanupPolicy,
      disableMemories: typeof rawCodex.disableMemories === 'boolean' ? rawCodex.disableMemories : DEFAULT_CONFIG.codex.disableMemories,
      disableHistory: typeof rawCodex.disableHistory === 'boolean' ? rawCodex.disableHistory : DEFAULT_CONFIG.codex.disableHistory,
      disableNotify: typeof rawCodex.disableNotify === 'boolean' ? rawCodex.disableNotify : DEFAULT_CONFIG.codex.disableNotify,
      autoArchiveOnComplete,
      codexHome
    },
    pi: {
      enabled: piEnabled
    }
  };
}
