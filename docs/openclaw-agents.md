# OpenClaw — Agents

An agent is a "fully scoped brain" with its own workspace, state, and isolated sessions.

## What Defines an Agent

- Own **workspace** directory (personality, files, notes)
- Dedicated **state directory** for auth and config
- **Isolated session storage** under `~/.openclaw/agents/<agentId>/sessions`

## Workspace Files (Identity Layer)

| File | Purpose |
|------|---------|
| `SOUL.md` | Core personality, values, tone, behavioral rules. First file injected into context. |
| `AGENTS.md` | Operational rules, memory management, safety rules, when to speak vs. stay quiet. |
| `USER.md` | User-specific context and preferences. |
| `IDENTITY.md` | Metadata: name, appearance, emoji (lighter than SOUL.md). |
| `HEARTBEAT.md` | Checklist of periodic monitoring tasks. |
| `MEMORY.md` | Long-term curated facts and preferences. |
| `memory/YYYY-MM-DD.md` | Daily append-only logs. |
| `TOOLS.md` | Environment-specific tool notes (camera names, SSH hosts, voices). |
| `BOOTSTRAP.md` | First-run onboarding script. Deleted after setup. |

## Session Initialization

Every session: read `SOUL.md` → `USER.md` → `memory/` (today + yesterday).

## Session Types

- **Main session (`agent:main`)**: Trusted operator, full host tool access
- **DM/Group sessions**: Untrusted by default, sandboxed (Docker containers)

## Configuration

In `openclaw.json`:

```json5
{
  "agents": {
    "defaults": {
      "model": { "primary": "kimi/kimi-for-coding" },
      "imageModel": { "primary": "kimi/kimi-for-coding" },
      "workspace": "/Users/stark/.openclaw/workspace",
      "compaction": { "mode": "safeguard" },
      "heartbeat": { "every": "30m" }
    },
    "list": [
      {
        "id": "ultron",
        "name": "ultron",
        "workspace": "~/.openclaw/agents/ultron/workspace",
        "agentDir": "~/.openclaw/agents/ultron/agent",
        "model": "kimi/kimi-for-coding",
        "heartbeat": { "every": "30m" },
        "identity": { "name": "Ultron", "emoji": "🤖" }
      }
    ]
  }
}
```

## Inter-Agent Communication

Two built-in mechanisms (requires `tools.agentToAgent` enabled):

| Tool | Purpose |
|------|---------|
| `sessions_spawn` | Spawn tasks to other agents in isolated sub-agent sessions |
| `sessions_send` | Direct messaging between agents for synchronous back-and-forth |

For advanced setups, external MQ (e.g., Redis) can be layered on top for durable task recovery and checkpoint/resume. See [Multi-Agent Systems](openclaw-multi-agent.md) for full details on native comms, community projects, and architecture patterns.
