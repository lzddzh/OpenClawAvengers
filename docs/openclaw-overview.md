# OpenClaw — Overview

## What Is It

OpenClaw is a free, open-source, self-hosted AI agent runtime and message router. It runs as a long-running Node.js daemon on your machine, connecting 30+ messaging platforms to AI models that can execute real-world tasks (file I/O, shell commands, browser automation, calendar, etc.).

**Creator:** Peter Steinberger (founder of PSPDFKit, later joined OpenAI in Feb 2026).

**History:** Published Nov 2025 as "Clawdbot" → renamed "Moltbot" (Jan 27, 2026, Anthropic trademark issue) → renamed "OpenClaw" (Jan 30, 2026). Went viral late Jan 2026 (324k+ GitHub stars). Moved to an open-source foundation Feb 14, 2026.

**Requirements:** Node.js >= 22. Install via npm/pnpm.

## Links

- Site: https://openclaw.ai/
- Docs: https://docs.openclaw.ai/
- GitHub: https://github.com/openclaw/openclaw
- ClawHub (skills registry): https://clawhub.com
- Wikipedia: https://en.wikipedia.org/wiki/OpenClaw

## Five-Component Architecture

### 1. Gateway
- Central WebSocket control plane at `ws://127.0.0.1:18789`
- Long-running daemon that routes messages between channels and Brain
- Never performs reasoning — only routes
- Manages session state, channels, cron scheduler, heartbeat timer
- Loopback by default; remote via SSH tunneling or Tailscale

### 2. Brain
- The LLM layer — model-agnostic (Anthropic, OpenAI, local via Ollama/MLX, 40+ providers)
- Implements a ReAct reasoning loop (reason-act-observe cycle)
- Model failover and auth profile rotation supported

### 3. Memory
- Plain Markdown files on disk as source of truth
- Two layers: `MEMORY.md` (curated) and `memory/YYYY-MM-DD.md` (daily logs)
- Hybrid search (vector similarity + BM25 keyword matching)
- Default backend: SQLite; advanced: QMD (local-first BM25 + vectors + reranking)

### 4. Skills
- Extension system using Markdown files with YAML frontmatter
- 100+ bundled; 5,400+ on ClawHub
- Define how the agent performs specific tasks

### 5. Heartbeat
- Every N minutes, Gateway sends agent a heartbeat prompt
- Agent reads `HEARTBEAT.md` checklist, checks on things
- Replies `HEARTBEAT_OK` if nothing needs attention
