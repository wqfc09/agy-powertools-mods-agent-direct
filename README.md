# agy-powertools-mods-agent-direct

Direct native-protocol, zero-dependency Agy Powertools companion subagent adapter (`Subagent Adapter v1.1 + nestedAgents`) that talks directly to each coding engine's official interactive server protocol:

- **Codex App Server (`codex/<model>`)**: dynamic model discovery (`model/list` with `inputModalities`), multimodal image attachments (`localImage` input items), live mid-run steering (`turn/steer`), mid-run questioning (`item/tool/requestUserInput`), nested grandchild agent telemetry (`collabAgentToolCall`, `subAgentActivity`, child thread events), dedicated `AGY-Powertools` section grouping with memory/history/notify isolation (`features.memories=false`, `history.persistence="none"`, `notify=[]`), and configurable cleanup (`archive-and-delete` / `archive-only` / `keep`) while preserving the `AGY-Powertools` section.
- **Pi CLI (`pi/<model>`)**: optional upstream `pi --mode rpc` model discovery (`get_available_models` with `input` modalities), multimodal image attachments (magic-byte MIME detection + base64 `ImageContent`), buffered reasoning steps, persistent `.jsonl` sessions in private `plugin_data`, live mid-run steering (`type: "steer"`), extension UI questioning (`extension_ui_request`), and contained session file deletion.

> Supersedes and replaces the retired `agy-powertools-mods-pi` adapter by connecting directly to Codex App Server and Pi CLI RPC under one configurable plugin with built-in hot-reloadable `config.json`.

## Host Compatibility Matrix (Automatic Capability Negotiation)

This adapter negotiates optional protocol extensions from the host `run` handshake so it runs cleanly on stock upstream Agy Powertools as well as extended hosts:

| Host Version | Works Out of the Box | Auto-Negotiated Behavior |
| :--- | :--- | :--- |
| **Upstream Agy Powertools `v2.21.0-beta.22+` (Adapter v1.1 + Images + Workgroup UI)** | Everything below + **multimodal image attachments (`capabilities.images: true`)**: Codex `localImage` and Pi base64 `ImageContent` with magic-byte MIME detection | Image paths passed by the host in `run` (`images: string[]`) are validated up front and forwarded natively to `turn/start` (`localImage`) or Pi `prompt` (`ImageContent`). |
| **Upstream Agy Powertools `v2.21.0-beta.14+` (Adapter v1.1 + Workgroup UI)** | Dynamic Codex & Pi model discovery, persistent thread resume, `AGY-Powertools` section grouping, memory/history/notify isolation, single-step `lastUsage` context reporting, **live mid-run steering (`steering: true`)**, **mid-run questioning (`question`/`question_reply`)**, **Clear/Delete cleanup (`delete`)**, and native workgroup tool/thinking summaries (`edit_file` / `shell`) | Full Adapter v1.1 enabled automatically; child thread events are suppressed and `collabAgentToolCall` degrades cleanly into a normal parent tool step so grandchild output never pollutes the parent reply. |
| **Older Upstream Agy Powertools (Adapter v1.0)** | Dynamic model discovery, persistent thread resume, `AGY-Powertools` section grouping, memory/history/notify isolation | `steering` defaults off (server input prompts decline cleanly without hanging) and child events stay suppressed. |
| **Extended / Fork Hosts (`nestedAgents: true`)** | Everything above + full nested grandchild telemetry (`child_agent` and `childId`-scoped events) | Unlocked automatically when the host sends `nestedAgents: true` in the `run` handshake. |

---

## Agent Interactive Installation Guide (Read First)

When an AI Agent is asked to install this repository into `~/.gemini/config/plugins/agy-powertools-mods-agent-direct`, follow this exact order:

### Step 1: Check for Legacy `agy-powertools-mods-pi` and Migrate First

Before installing or finalizing configuration, check whether `~/.gemini/config/plugins/agy-powertools-mods-pi` already exists on the user's machine:

- **If legacy `agy-powertools-mods-pi` is found**:
  1. Inform the user that `agy-powertools-mods-pi` is retired and superseded by `agy-powertools-mods-agent-direct`, and complete migration **first** so Pi is not registered twice.
  2. Default `"pi": { "enabled": true }` in `config.json` (unless the user chooses to disable Pi), and note that previously saved model targets migrate from `mod:pi::<model>` to `mod:agent-direct::pi/<model>`.
  3. Ask the user for confirmation, then remove the retired plugin directory (and optionally its old isolated session directory):
     ```bash
     rm -rf ~/.gemini/config/plugins/agy-powertools-mods-pi
     # Optional (only if old Pi session logs are no longer needed):
     rm -rf ~/.gemini/antigravity/plugin_data/agy-powertools-mods-pi
     ```
  4. Remind the user to disable trust for `agy-powertools-mods-pi` and enable trust for `agy-powertools-mods-agent-direct` in **Powertools -> Settings -> Advanced -> Plugins for Powertools**.

### Step 2: Install Side-by-Side

Clone without touching `agy-powertools`, other plugins, `app.asar`, accounts, or chat history:

```bash
git clone https://github.com/wqfc09/agy-powertools-mods-agent-direct.git \
  ~/.gemini/config/plugins/agy-powertools-mods-agent-direct
```

### Step 3: Ask the User 3 Quick Configuration Questions

Before finishing setup, ask the user how they want `config.json` configured (defaults are pre-filled):

- **Codex Desktop project name (`codex.projectName`)**: default `"AGY-Powertools"` (checks `project/list`, creates an empty-root project if missing, and attaches new threads via `thread/start.projectId`; set to `""` to disable). Optional `codex.sectionName` defaults to `""`.
- **Codex cleanup policy (`codex.cleanupPolicy`)** when clicking Clear/Delete in Powertools (the project/section itself is never deleted):
  1. `"delete"` *(default)*: permanently delete the Codex thread directly (`thread/delete`) without archiving first.
  2. `"archive-and-delete"`: direct `thread/delete`, falling back to `thread/archive` only on older Codex CLIs lacking `thread/delete`.
  3. `"archive-only"`: archive the Codex thread without deleting its rollout history (`thread/archive` only).
  4. `"keep"`: clear only Powertools' local record and leave the Codex thread untouched.
- **Enable Pi CLI channel (`pi.enabled`)**: optional (`true` to probe/enable `pi/*` models when local `pi` CLI is installed; `false` to disable Pi completely and skip probing `pi`).

### Step 4: Write `config.json`, Verify, and Activate / Hot-Reload

Write the user's choices into `~/.gemini/config/plugins/agy-powertools-mods-agent-direct/config.json` and run:

```bash
node ~/.gemini/config/plugins/agy-powertools-mods-agent-direct/adapter.mjs config
echo '{"protocolVersion":1,"action":"probe"}' | node ~/.gemini/config/plugins/agy-powertools-mods-agent-direct/adapter.mjs probe
```

- **First install**: verify `plugin.json` version (`0.2.0`), remind the user to restart Antigravity once, and enable trust in **Powertools -> Settings -> Advanced -> Plugins for Powertools**.
- **Subsequent `config.json` edits (Hot Reload)**: no Antigravity restart is required; edit `config.json` and call `external_list_workers({ includeCompanionCatalog: true, forceCompanionCatalog: true })` to hot-refresh the model catalog immediately. See [MAINTENANCE.md](./MAINTENANCE.md) for the full Agent maintenance playbook.

---

## Built-in `config.json` (Hot Reload Supported)

Located at `~/.gemini/config/plugins/agy-powertools-mods-agent-direct/config.json`:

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

- Every `probe`, `run`, and `delete` call reads `config.json` fresh from disk via `lib/config.mjs`.
- Changing `codex.projectName`, `codex.sectionName`, `codex.cleanupPolicy`, or isolation flags takes effect on the very next `run` or Clear/Delete action.
- Toggling `codex.enabled` or `pi.enabled` hot-reloads on the next `probe` (triggerable immediately via `external_list_workers({ includeCompanionCatalog: true, forceCompanionCatalog: true })`).
- Full field docs, troubleshooting, and reconfiguration steps live in [MAINTENANCE.md](./MAINTENANCE.md).

---

## Why Codex App Server vs. Built-in Codex?

Agy Powertools' built-in Codex backend runs one-shot non-interactive `codex exec --json` processes. This companion plugin talks to the locally installed `codex app-server` over bidirectional JSON-RPC/stdio, enabling capabilities that `codex exec` does not provide:

| Capability | Built-in `codex exec` | `codex/*` via `agent-direct` (`codex app-server`) |
|---|---|---|
| Dynamic model & effort discovery | Static / CLI config | Live `model/list` + `config/read` |
| Multimodal image attachments | Supported (`v2.21.0-beta.22+`) | Native `localImage` in `turn/start` & `turn/steer` |
| Mid-run live steering (`external_steer_worker`) | Not supported | Native `turn/steer` |
| Mid-run clarifying questions | Not supported | Native `item/tool/requestUserInput` |
| Nested grandchild subagent telemetry | Not exposed | Native `collabAgentToolCall`, `subAgentActivity`, and child thread event routing |
| Codex Desktop organization & cleanup | Local Powertools record only | Dedicated `AGY-Powertools` project (`projectId`) + direct `thread/delete` cleanup (never deletes the project) |

---

## Prerequisites & Host Compatibility

- **Node.js**: uses the Node runtime provided by Antigravity / Powertools (zero npm dependencies).
- **Codex CLI (optional)**: install and sign in to the official `codex` CLI (tested with `v0.178.0`; override binary path with `CODEX_BIN`). Reuses your existing local Codex login and `~/.codex/config.toml` without reading or copying `auth.json` or OS keyrings.
- **Pi CLI (optional)**: install upstream `pi` CLI (`@earendil-works/pi-coding-agent` or compatible `--mode rpc` build; override path with `PI_CLI_BIN`).
- **Either driver can run independently**: disable either driver in `config.json`, or run with only one CLI installed.
- **Host graceful degradation**:
  - Works on Powertools `Subagent Adapter v1.0` hosts for model probing, streaming, and resume.
  - Full `steering`, `cleanup`, and `nestedAgents` (grandchild switcher + MCP card strip) require a Powertools host supporting `Subagent Adapter v1.1 + nestedAgents`.

---

## Model & Session Routing

- Models are namespaced as `codex/<model>` and `pi/<model>` (plus `codex/default` and `pi/default`).
- Session IDs are prefixed as `codex:<threadId>` and `pi:<sessionId>` so `resume` and `delete` route unambiguously to the owning driver.

---

## Codex Thread Isolation & Desktop Hygiene

Upstream `codex app-server` currently tags newly started persistent threads with `SessionSource::VSCode`, which shares the default `~/.codex` store with Codex Desktop. This driver keeps your personal Codex workspace and memories clean by default:

1. **Runtime isolation flags (enabled by default in `config.json`)**:
   - `-c features.memories=false`: prevents Codex Memory from ingesting subagent sessions into your personal Codex memories.
   - `-c 'history.persistence="none"'`: avoids writing subagent prompts into `~/.codex/history.jsonl`.
   - `-c 'notify=[]'`: suppresses desktop turn-ended notification hooks configured in `~/.codex/config.toml`.
2. **Zero-disk ephemeral mode (`ephemeral: true`)**:
   - Stateless / ephemeral runs pass `ephemeral: true` to `thread/start`, skip project/section grouping, and leave zero files or SQLite rows behind.
3. **Dedicated Codex Desktop project (`AGY-Powertools`)**:
   - Before starting a persistent thread, the driver checks `project/list` for `codex.projectName` (`AGY-Powertools`), creates it with empty `roots: []` via `project/create` if missing, and passes `projectId` into `thread/start` while preserving each subagent's real `cwd` and sandbox.
   - Resuming legacy threads without a `projectId` automatically backfills them via `thread/metadata/update`. Older Codex CLIs without `project/*` degrade gracefully without breaking turns.
   - Optional `codex.sectionName` (default `""`) remains available if you also want sidebar section grouping via `threadSection/*` and `thread/section/move`.
4. **Direct delete cleanup preserving the project**:
   - Default `delete`: runs `thread/delete` directly on Clear/Delete without archiving first, while never deleting the `AGY-Powertools` project itself.
   - Optional `archive-and-delete`: runs `thread/delete` directly and falls back to `thread/archive` only on older CLIs without `thread/delete`.
   - Optional `archive-only`: archives on Clear/Delete without deleting rollout files.
   - Optional `keep`: skips Codex-side changes on Clear/Delete.
5. **Opt-in 100% physical isolation (`codex.codexHome`)**:
   - Set `codex.codexHome` in `config.json` (or `AGY_CODEX_HOME`) to a private writable directory to forward both `CODEX_HOME` and `CODEX_SQLITE_HOME`.
   - The adapter **never** reads, copies, or symlinks `~/.codex/auth.json`; sign in once inside that directory (`CODEX_HOME=/path/to/dir codex login`) or supply `OPENAI_API_KEY`.

---

## Permissions & Security Scope

- Spawns only locally installed `codex` / `pi` executables with `shell: false` after explicit user opt-in in **Settings -> Advanced -> Plugins for Powertools**.
- Never modifies `app.asar`, Powertools internal settings, `~/.codex/state_5.sqlite`, OS keyrings, or OAuth credentials.
- Codex runs with `approvalPolicy: "never"`; non-question server approval requests (command/file/MCP elicitation/permissions) are explicitly declined, and only `item/tool/requestUserInput` is bridged to the Powertools question prompt when `steering` is enabled.

| Powertools Permission Tier | `codex/*` Driver Mapping | `pi/*` Driver Mapping |
|---|---|---|
| `read-only` | Codex sandbox `read-only` | `--tools read,grep,find,ls` scoped to `cwd` |
| `workspace-write` | Codex sandbox `workspace-write` | `--tools read,grep,find,ls,edit,write` scoped to `cwd` |
| `workspace-exec` | Codex sandbox `workspace-write` | `--tools read,grep,find,ls,edit,write,bash` scoped to `cwd` |
| `full-access` | Codex sandbox `danger-full-access` | `--tools read,grep,find,ls,edit,write,bash` (no filesystem sandbox) |

> Note: `pi/*` permission tiers rely on Pi CLI `--tools` allowlists and `cwd`, not a kernel/path-level filesystem sandbox.

---

## Migrating from `agy-powertools-mods-pi`

`agy-powertools-mods-pi` is retired and superseded by `agy-powertools-mods-agent-direct`:

1. Install `agy-powertools-mods-agent-direct` and set `"pi": { "enabled": true }` in `config.json`.
2. In **Powertools -> Settings -> Advanced -> Plugins for Powertools**, enable trust for `agy-powertools-mods-agent-direct` and disable trust for `agy-powertools-mods-pi`.
3. Update your default target (if previously pinned to `mod:pi::...`) to `mod:agent-direct::pi/<model>` (or `mod:agent-direct::codex/<model>`).
4. Once verified, optionally remove the legacy plugin folder and its old session store:
   ```bash
   rm -rf ~/.gemini/config/plugins/agy-powertools-mods-pi ~/.gemini/antigravity/plugin_data/agy-powertools-mods-pi
   ```
   *(New Pi sessions are stored separately under `~/.gemini/antigravity/plugin_data/agy-powertools-mods-agent-direct/pi-sessions/`.)*
