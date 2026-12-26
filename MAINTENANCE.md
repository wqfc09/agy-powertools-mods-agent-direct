# Maintenance & Agent Configuration Guide

This guide is designed for AI Agents and power users maintaining `agy-powertools-mods-agent-direct` after installation.

Installed plugin path (default):
`~/.gemini/config/plugins/agy-powertools-mods-agent-direct/`

---

## 1. Built-in `config.json` & Hot Reload Rules

All runtime behavior is controlled by `config.json` inside the plugin root directory:

```json
{
  "codex": {
    "enabled": true,
    "projectName": "AGY-Powertools",
    "sectionName": "",
    "cleanupPolicy": "delete",
    "disableMemories": true,
    "disableHistory": true,
    "disableNotify": true,
    "autoArchiveOnComplete": false,
    "codexHome": ""
  },
  "pi": {
    "enabled": true
  }
}
```

### Hot Reload / Hot Refresh Behavior

Because Agy Powertools spawns `node adapter.mjs <action>` fresh for every `probe`, `run`, and `delete` call, `lib/config.mjs` reads `config.json` fresh from disk on every invocation:

| What Changed | How to Hot-Reload | Restart Antigravity? |
|---|---|---|
| `codex.projectName`, `codex.sectionName`, `codex.cleanupPolicy`, `codex.disableMemories`, `codex.disableHistory`, `codex.disableNotify`, `codex.autoArchiveOnComplete`, `codex.codexHome` | Takes effect **immediately** on the very next `run` or Clear/Delete action | **No** |
| `codex.enabled` or `pi.enabled` | Call MCP `external_list_workers({ includeCompanionCatalog: true, forceCompanionCatalog: true })` (or click Refresh in Powertools Subagent settings) to hot-refresh the cached model catalog | **No** |
| Code changes in `adapter.mjs`, `drivers/*.mjs`, `lib/*.mjs` | Takes effect on the next `probe` / `run` / `delete`; call `external_list_workers({ includeCompanionCatalog: true, forceCompanionCatalog: true })` to hot-refresh catalog | **No** |
| Changes to `plugin.json` or `subagent-adapter.json` | Requires restarting Antigravity so Powertools re-reads plugin manifests | **Yes** |

---

## 2. Field Reference & Valid Values

| Key | Type | Default | Valid Values / Notes |
|---|---|---|---|
| `codex.enabled` | boolean | `true` | Enable or disable the `codex/*` driver (`codex app-server`). |
| `codex.projectName` | string | `"AGY-Powertools"` | Dedicated Codex project name (`project/list` -> `project/create` with empty `roots: []` -> `thread/start.projectId`). Set to `""` to disable project grouping. The project itself is never deleted during session cleanup. |
| `codex.sectionName` | string | `""` | Optional Codex Desktop sidebar section name (`threadSection/*` -> `thread/section/move`). Disabled by default (`""`) in favor of `codex.projectName`. The section itself is never deleted during cleanup. |
| `codex.cleanupPolicy` | string | `"delete"` | Action when the user clears/deletes a worker in Powertools: `"delete"` (direct hard delete via `thread/delete`, skipping archive), `"archive-and-delete"` (direct `thread/delete`, falling back to `thread/archive` only on older CLIs without `thread/delete`), `"archive-only"` (archive without deleting rollout files), or `"keep"` (leave Codex thread untouched). |
| `codex.disableMemories` | boolean | `true` | Passes `-c features.memories=false` so Codex Memory does not ingest subagent sessions. |
| `codex.disableHistory` | boolean | `true` | Passes `-c history.persistence="none"` so `~/.codex/history.jsonl` stays clean. |
| `codex.disableNotify` | boolean | `true` | Passes `-c notify=[]` to suppress Codex Desktop turn-ended notifications. |
| `codex.autoArchiveOnComplete` | boolean | `false` | If `true`, also calls `thread/archive` right after every turn completes. Leave `false` to keep active sessions visible inside `codex.projectName` until cleared. |
| `codex.codexHome` | string | `""` | Optional private directory forwarded to both `CODEX_HOME` and `CODEX_SQLITE_HOME` for 100% physical isolation. Never copy or symlink `~/.codex/auth.json` here; sign in once with `CODEX_HOME=<dir> codex login` or supply `OPENAI_API_KEY`. |
| `pi.enabled` | boolean | `true` | Enable or disable the `pi/*` driver (`pi --mode rpc`). When `false`, `probe` skips spawning `pi` completely. |

---

## 3. Agent Playbook: Reconfiguring `config.json` Safely

When a user asks you to change settings (for example, changing the Codex project name, switching cleanup policy, or toggling Pi):

1. **Inspect current effective configuration**:
   ```bash
   node ~/.gemini/config/plugins/agy-powertools-mods-agent-direct/adapter.mjs config
   ```
2. **Edit `~/.gemini/config/plugins/agy-powertools-mods-agent-direct/config.json`** preserving valid JSON and keeping unspecified keys intact.
3. **Verify and hot-reload immediately (no Antigravity restart needed)**:
   ```bash
   node ~/.gemini/config/plugins/agy-powertools-mods-agent-direct/adapter.mjs config
   echo '{"protocolVersion":1,"action":"probe"}' | node ~/.gemini/config/plugins/agy-powertools-mods-agent-direct/adapter.mjs probe
   ```
4. **Hot-refresh Powertools' live companion catalog** by calling:
   `external_list_workers({ includeCompanionCatalog: true, forceCompanionCatalog: true })`
   (or tell the user to click Refresh in Powertools Subagent settings if MCP is not currently active). No Antigravity restart is required for `config.json` changes.

---

## 4. Upgrading & Preserving User Configuration

When updating the installed plugin from GitHub:

1. **Back up or preserve `config.json`** before overwriting files (or use `git pull` if cloned directly, stashing/restoring `config.json` if needed).
2. Merge any new keys from the repository's default `config.json` without losing the user's chosen `projectName`, `sectionName`, `cleanupPolicy`, or `pi.enabled`.
3. Run `npm test` (if tests are present) and `node adapter.mjs probe` to confirm both drivers behave cleanly.
4. Only ask the user to restart Antigravity if `plugin.json` or `subagent-adapter.json` changed.

---

## 5. Troubleshooting

- **Deleted thread still appears briefly in Codex Desktop sidebar**: Codex Desktop runs its own background daemon with an in-memory sidebar cache. When the plugin deletes a thread from an independent `codex app-server` subprocess, SQLite and rollout files are cleaned immediately, and Codex Desktop removes the stale item on its next sidebar refresh or restart.
- **Neither driver detected during `probe`**: Verify `codex --version` or `pi --version` in the user's shell, or set `CODEX_BIN` / `PI_CLI_BIN` if binaries live outside standard `PATH` locations.
- **Migrating from legacy `agy-powertools-mods-pi`**:
  1. Ensure `"pi": { "enabled": true }` in `config.json` and enable trust for `agy-powertools-mods-agent-direct`.
  2. Disable trust for `agy-powertools-mods-pi` and update any saved model targets from `mod:pi::...` to `mod:agent-direct::pi/...`.
  3. After user confirmation, remove `~/.gemini/config/plugins/agy-powertools-mods-pi` (and optionally `~/.gemini/antigravity/plugin_data/agy-powertools-mods-pi`) so Pi models do not appear twice.

---

## 6. Security Invariants (Never Violate During Maintenance)

- Never patch `app.asar` or Powertools internal settings files.
- Never read, copy, or symlink `~/.codex/auth.json` or OS keyrings.
- Never write directly to `~/.codex/state_5.sqlite`; always use official `codex app-server` JSON-RPC methods (`project/*`, `thread/metadata/update`, `threadSection/*`, `thread/section/move`, `thread/archive`, `thread/delete`).
- Never call `project/delete` or `threadSection/delete` on the user's configured `codex.projectName` or `codex.sectionName` during cleanup.
