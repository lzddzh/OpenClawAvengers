# OpenClaw — Configuration

Config lives at `~/.openclaw/openclaw.json` (JSON5 format). Strict validation — unknown keys prevent startup.

## Root-Level Sections

| Section | Purpose |
|---------|---------|
| `agents` | Agent defaults + list of agent objects (id, workspace, model overrides) |
| `channels` | Per-provider config (enabled, dmPolicy, allowFrom, groupPolicy) |
| `gateway` | Port (default 18789), bind address, hot-reload mode, health checks |
| `session` | DM scope, thread bindings, auto-reset (daily mode) |
| `models` | Primary model, fallbacks, catalog with aliases and custom base URLs |
| `hooks` | Internal hooks (boot-md, command-logger, session-memory, etc.) |
| `cron` | Scheduler (enabled, maxConcurrentRuns, sessionRetention) |
| `env` | Environment variables (inline vars, shell env import, `${VAR}` substitution) |
| `bindings` | Multi-agent routing rules (channel + accountId + peer → agentId) |
| `skills` | Skill entries with per-skill enable/disable and config |
| `plugins` | Plugin entries, allow/deny lists, exclusive slots |
| `tools` | Tool settings (e.g., `agentToAgent` for inter-agent messaging) |
| `messages` | TTS config (auto mode, provider, voice) |
| `commands` | Native commands, restart, ownerDisplay |

## Hot-Reload

**No restart needed:** channels, agents, models, hooks, cron, heartbeat, session, tools, browser, UI, logging.

**Restart required:** gateway server settings (port, bind, auth, TLS), discovery, plugins.

## Models Configuration

```json5
{
  "models": {
    "mode": "merge",  // keep built-in providers as fallbacks
    "providers": {
      "provider-name": {
        "baseUrl": "https://api.example.com/v1",
        "apiKey": "...",
        "api": "openai-completions",  // or "anthropic-messages"
        "headers": { "User-Agent": "..." },
        "models": [{
          "id": "model-id",
          "name": "Display Name",
          "reasoning": false,
          "input": ["text", "image"],
          "cost": { "input": 0.45, "output": 2.25, "cacheRead": 0.07, "cacheWrite": 0 },
          "contextWindow": 262144,
          "maxTokens": 262144
        }]
      }
    }
  }
}
```

## CLI Config Commands

```bash
openclaw config get <path>
openclaw config set <path> <value>
openclaw config unset <path>
openclaw doctor --fix
```

## Gateway

- Binds loopback only (`127.0.0.1:18789`) by default
- WebSocket control plane for: agent runtime, CLI, WebChat, companion apps
- Remote access: SSH tunneling or Tailscale Serve/Funnel
- Non-loopback requires auth tokens
- RPC rate limiting: 3 config writes per 60s per device+IP

## Cron Jobs

- 5/6-field cron expressions with timezone support
- Run in isolated sessions (don't pollute main history)
- Model overrides per job
- Load spreading: top-of-hour schedules auto-staggered 0-5 min
- CLI: `--cron`, `--tz`, `--session`, `--model`, `--announce`, `--at` (one-shot)

## Docs
- https://docs.openclaw.ai/gateway/configuration
- https://docs.openclaw.ai/gateway/remote
- https://docs.openclaw.ai/automation/cron-vs-heartbeat
