# OpenClaw — Claude Code Reference

This is Stark's OpenClaw installation. OpenClaw is a self-hosted AI agent runtime and message router.

## Documentation

Reference docs for OpenClaw concepts and this setup live in `~/.openclaw/docs/`:

### General OpenClaw
- [Overview & Architecture](docs/openclaw-overview.md) — what OpenClaw is, 5-component architecture
- [Channels](docs/openclaw-channels.md) — messaging platforms (Telegram, WhatsApp, Discord, etc.)
- [Agents](docs/openclaw-agents.md) — workspaces, identity files, session types
- [Multi-Agent Systems](docs/openclaw-multi-agent.md) — native comms (sessions_send/spawn), community projects (Antfarm, ClawHub skill, etc.), architecture patterns, layered design
- [Skills](docs/openclaw-skills.md) — Markdown-based extension system, ClawHub registry
- [Plugins](docs/openclaw-plugins.md) — TypeScript runtime plugins, categories, hooks vs slots
- [Configuration](docs/openclaw-configuration.md) — openclaw.json structure, hot-reload, gateway, cron
- [Security & Companion Apps](docs/openclaw-security.md) — 5 security layers, Canvas/A2UI, iOS/Android nodes

### This Setup (Stark-specific)
- [Local Models (MLX)](docs/local-models.md) — MLX servers, model configs, launchd services, ports
- [Virtual Company](docs/virtual-company.md) — multi-agent team architecture, Redis MQ, task flow, Mem0
- [Communication Architecture](docs/communication-architecture.md) — queue daemon, dispatch.js commands, message flow, RESP parser, bugs fixed

## Key Paths

| What | Path |
|------|------|
| Main config | `~/.openclaw/openclaw.json` |
| Main workspace | `~/.openclaw/workspace/` |
| Agent workspaces | `~/.openclaw/agents/<id>/workspace/` |
| Skills | `~/.openclaw/skills/` |
| Plugins/extensions | `~/.openclaw/extensions/` |
| Scripts | `~/.openclaw/scripts/` |
| MLX venv | `~/.openclaw/mlx-env/` |
| Redis data | `~/.openclaw/redis/data/` |
| Logs | `~/.openclaw/logs/` |

## Ports

| Service | Port |
|---------|------|
| OpenClaw Gateway | 18789 |
| MLX Text Server | 8321 |
| MLX VLM Server | 8322 |
| Redis Stack (MQ + Mem0) | 6380 |

## Architecture Notes

Stark's virtual company uses a **custom Redis MQ layer** for inter-agent communication instead of OpenClaw's native `sessions_send`/`sessions_spawn`. This is intentional — the Redis MQ provides durable task recovery (checkpoint/resume, at-least-once delivery, automatic stale task recovery) that native comms lack. If an agent times out with native spawn, the task context is lost; with Redis MQ, tasks persist and resume from checkpoints.

### Three-Layer Architecture

```
Layer 3: SOUL.md                           → WHO (role identity, decision logic)
Layer 2: virtual-company skill (dispatch.js) → HOW (typed commands, validation, wake-ups)
Layer 1: redis-mq skill (mq.js)             → WHAT (durable transport, checkpoints, recovery)
```

- **`~/.openclaw/skills/virtual-company/`** — high-level dispatch commands (`dispatch.js request`, `dispatch.js handoff`, `dispatch.js done`, `dispatch.js bugs`, etc.)
- **`~/.openclaw/skills/redis-mq/`** — low-level MQ transport (`mq.js publish`, `take`, `ack`, `nack`, `checkpoint`, `recover`)
- **`~/.openclaw/scripts/queue-daemon.js`** — persistent daemon that polls all 5 queues and delivers tasks to agents via `openclaw gateway call agent`
- SOUL.md files reference dispatch skill commands; agents never poll their own queues (daemon handles all consumption)
- Agents use `memory_search`/`memory_store` tools from the official `@mem0/openclaw-mem0` plugin for memory
- Dev uses `dispatch.js handoff` (not `done`) to route completed work to QA/Designer for review

See [Communication Architecture](docs/communication-architecture.md) for the full queue daemon design, message flow, and dispatch command reference.

## Official Docs
- https://docs.openclaw.ai/
- https://clawhub.com (skills registry)
