# Communication Architecture — Queue Daemon & Message Flow

How the virtual company agents communicate reliably through the queue daemon.

---

## Overview

Agents communicate via **Redis MQ queues** managed by a single **queue daemon** (`queue-daemon.js`). The daemon is the only process that reads from queues — agents never poll their own queues. This eliminates race conditions and message loss.

```
┌─────────────────────────────────────────────────────────┐
│                    Queue Daemon                         │
│              (com.openclaw.queue-daemon)                │
│                                                         │
│   Polls all 5 queues every 2s via persistent Redis conn │
│                                                         │
│   secretary ──▶ Jarvis NL → Telegram Bot API            │
│   ceo       ──▶ openclaw gateway call agent steve       │
│   dev       ──▶ openclaw gateway call agent ultron      │
│   qa        ──▶ openclaw gateway call agent vision      │
│   designer  ──▶ openclaw gateway call agent natasha     │
└─────────────────────────────────────────────────────────┘
```

Agents **publish** to other agents' queues using `dispatch.js`. The daemon **takes** from those queues and **delivers** the task content directly to the target agent via `openclaw gateway call agent`.

---

## Why a Daemon? Why Not Direct Agent-to-Agent Calls?

Agents *could* call each other directly — nothing stops Vision from running `openclaw gateway call agent ultron` after a code review. The problem is what happens when it fails.

```
Direct call:    Vision ──call──▶ Ultron    (fails = lost forever)

With queue:     Vision ──publish──▶ [Redis] ──daemon──▶ Ultron
                                      │
                                 persists here
                                 until delivered
```

If Vision calls Ultron directly and Ultron's session is busy, timed out, or crashed, the bug report is gone. Vision has already moved on — nobody retries, nobody knows it was lost.

The **queue is the durability layer**. The daemon is just the bridge that drains it:

- **Delivery fails?** Daemon nacks — message goes back in the queue with error context, retried next cycle.
- **3 failures?** Auto-escalates to secretary so the user knows something is stuck.
- **Agent crashes mid-task?** Task is still in the Redis processing key with its last checkpoint. It can resume.
- **Message ordering?** FIFO from the queue, not whichever gateway call lands first.
- **Secretary messages?** Need Jarvis NL generation + Telegram relay — no agent should need to know about the Bot API.

### What We Tried First (and Why It Broke)

The original design was exactly this: agents published to queues, then called `sessions_send` to wake the next agent, who would poll its own queue with `mq.js take`. Three things went wrong:

1. **Wake-ups were unreliable.** `sessions_send` is fire-and-forget. If the target agent's session was idle, expired, or mid-task, the wake never landed. The message sat in the queue forever. The pipeline just stopped — silently.

2. **Heartbeats competed for messages.** Each agent's heartbeat script also ran `mq.js take` as a "check for work" step. So you had the wake-up, the agent itself, and the heartbeat all racing for the same message. Jarvis's heartbeat was the worst — it consumed secretary messages (plan approvals, completions) in its webchat context, which has no connection to Telegram. Users never saw them.

3. **`mq.js take` wasn't atomic.** Two separate Redis commands: RPOP (remove from queue) then SET (save to processing). Two separate TCP connections. If SET timed out after RPOP succeeded, the message was gone — removed from the queue, never saved to processing. Irrecoverable.

The daemon solves all three: single consumer (no competition), always polling (no wake-ups needed), atomic Lua take (no message loss).

---

## Three-Layer Architecture

```
Layer 3: SOUL.md (per agent)         → WHO — role identity, decision logic, review criteria
Layer 2: dispatch.js (virtual-company skill) → HOW — typed commands, validation, routing
Layer 1: mq.js (redis-mq skill)     → WHAT — durable transport, checkpoints, error recovery
```

- **Agents** only touch Layer 2 (`dispatch.js`) in their workflows
- **Queue daemon** touches Layer 1 (`mq.js` operations via persistent Redis) for queue management
- **SOUL.md** files define how each agent reacts to incoming tasks and which `dispatch.js` command to use when done

---

## Queue Daemon (`queue-daemon.js`)

**Location:** `~/.openclaw/scripts/queue-daemon.js`
**Service:** `com.openclaw.queue-daemon` (launchd, KeepAlive)

### Key Design Decisions

**Persistent Redis connection** — A single TCP socket to Redis (`127.0.0.1:6380`), reused for all operations. Earlier versions spawned `node mq.js take` via `execSync` for each queue poll, creating ~150 TCP connections/minute. The persistent connection eliminates connection overhead and timeout-related message loss.

**Lua atomic take** — Messages are taken from queues using a Lua EVAL script that atomically RPOPs from the queue and SETs into the processing key in a single Redis operation:

```lua
local val = redis.call('RPOP', KEYS[1])
if not val then return nil end
local task = cjson.decode(val)
task['_processingStarted'] = ARGV[1]
local encoded = cjson.encode(task)
redis.call('SET', KEYS[2], encoded)
return encoded
```

Previously, `take` used two separate Redis commands (RPOP then SET). If the SET timed out after RPOP succeeded, the message was lost forever — removed from the queue but never saved to processing.

**Buffer-based RESP parser** — The Redis socket uses raw `Buffer` handling (no `setEncoding('utf8')`). Redis RESP protocol specifies bulk string lengths in bytes, not characters. With `setEncoding('utf8')`, `buffer.length` returns character count, which diverges from byte count for multi-byte UTF-8 characters (e.g., `→` = 3 bytes, 1 char). This caused the RESP parser to perpetually think bulk string responses were incomplete, hanging the daemon forever.

### Message Flow by Queue

**Secretary** (special handling):
1. Daemon takes message from `secretary` queue
2. Builds a prompt from the message (plan-approval, done, progress, blocked, question)
3. Calls Jarvis (`openclaw gateway call agent main`) with `--expect-final` to get NL response
4. Sends Jarvis's response to Telegram via Bot API
5. Falls back to a static template if Jarvis doesn't respond
6. Daemon acks the message (Jarvis doesn't need to)

**All other queues** (ceo, dev, qa, designer):
1. Daemon takes message from queue
2. Formats task details into a structured text message (includes `_id`, `_from`, `_retries`, error context, checkpoint context)
3. Fires-and-forgets to the target agent via `openclaw gateway call agent <id>`
4. Agent processes the task using its SOUL.md instructions
5. Agent calls `dispatch.js` when done, which publishes to the next queue and acks

### Heartbeat Isolation

Agent heartbeat scripts (`HEARTBEAT.md`) are **monitoring-only**. They check system health, queue lengths, and agent status — but they do NOT take messages from queues. Only the daemon consumes from queues. This prevents race conditions where a heartbeat poll and the daemon both grab the same message.

---

## dispatch.js — Command Reference

**Location:** `~/.openclaw/skills/virtual-company/scripts/dispatch.js`
**Required env vars:** `OPENCLAW_AGENT_ID`, `OPENCLAW_QUEUE`

### Task Lifecycle Commands

| Command | From → To | Purpose |
|---------|-----------|---------|
| `request` | Secretary → CEO | New feature/task request from user |
| `plan` | CEO → Secretary | Send plan for user approval |
| `plan-response` | Secretary → CEO | Relay user's approval/rejection |
| `subtask` | CEO → Dev/Designer | Dispatch a subtask |
| `handoff` | Dev → QA/Designer | Hand off completed work for review |
| `pass` | QA → CEO or Designer | Code approved (non-UI → CEO, UI → Designer) |
| `bugs` | QA → Dev | Code review failures |
| `design-pass` | Designer → CEO | UX approved |
| `design-fail` | Designer → Dev | UX issues found |
| `done` | CEO → Secretary | Report task completion to user |
| `progress` | CEO → Secretary | Progress update for user |

### Support Commands

| Command | Purpose |
|---------|---------|
| `checkpoint` | Save resumable progress (stored in Redis) |
| `fail` | Nack with error context (auto-retries up to 3, then escalates to secretary) |
| `blocked` | Report blocker to secretary for user notification |
| `question` | Ask a question (defaults to secretary) |

All commands that route to another agent also `ack` the current agent's processing key automatically.

---

## Full Pipeline — Verified End-to-End Flow

Captured from the Snake game task (2026-03-20), which successfully traversed all 5 agents:

```
User (Telegram)
  │
  ▼
Secretary (Jarvis)
  │  dispatch.js request → ceo queue
  ▼
CEO (Steve)
  │  dispatch.js plan → secretary queue → Telegram (plan approval)
  │  User approves → dispatch.js plan-response → ceo queue
  │  dispatch.js subtask dev → dev queue
  ▼
Dev (Ultron)
  │  Implements the feature
  │  dispatch.js handoff qa → qa queue
  ▼
QA (Vision)
  │  Reviews code
  ├─ Bugs found (round 1-2): dispatch.js bugs dev → dev queue → Dev fixes → back to QA
  ├─ Pass (UI task):          dispatch.js pass --ui → designer queue
  └─ Pass (non-UI):          dispatch.js pass → ceo queue
  ▼
Designer (Natasha)
  │  Reviews UX
  ├─ Issues (round 1-2): dispatch.js design-fail → dev queue → Dev fixes → back to QA
  └─ Pass:                dispatch.js design-pass → ceo queue
  ▼
CEO (Steve)
  │  dispatch.js done → secretary queue
  ▼
Secretary → Telegram
  │  Daemon: Jarvis NL → Bot API → User sees completion message
  ▼
User (Telegram) ✓
```

### Actual Timing (Snake Game)

```
00:29:32  Secretary receives request, dispatches to CEO
00:29:53  CEO sends plan to user for approval (via Telegram)
00:30:19  User approves plan
00:30:38  CEO dispatches subtask to Dev
00:31:51  Dev hands off to QA (handoff command works)
00:34:00  QA finds bugs, sends to Dev (round 1)
00:35:01  Dev fixes and resubmits to QA (round 2)
00:35:57  QA finds more bugs (round 2)
00:36:50  Dev fixes again, resubmits to QA (round 3)
00:37:57  QA passes, routes to Designer (UI task)
00:40:27  Designer finds UX issues, sends to Dev
00:43:47  Dev fixes UX, CEO receives design-review pass
00:44:02  CEO reports done to Secretary
00:44:08  Jarvis sends completion to Telegram
```

Total: ~15 minutes, 5 agents, 3 QA rounds + 1 design revision.

---

## Message Envelope

Messages use a flat envelope. System fields are `_` prefixed; payload fields are at the top level.

```json
{
  "_id": "abc123",
  "_from": "steve",
  "_publishedAt": "2026-03-20T00:30:38.123Z",
  "_retries": 0,
  "_errors": [],
  "_progress": null,
  "_processingStarted": "2026-03-20T00:30:40.456Z",

  "type": "review-request",
  "parentTaskId": "task-001",
  "subtaskId": "task-001-1",
  "summary": "Implemented Snake game with canvas rendering",
  "filesChanged": ["index.html", "game.js", "style.css"],
  "project": "snake-game",
  "projectPath": "~/projects/snake-game"
}
```

### Error Recovery

- **Checkpoints**: Saved via `dispatch.js checkpoint` → stored in Redis at `openclaw:mq:processing:<queue>` alongside the task
- **Retries**: On `nack`, error context is appended to `_errors` and task is requeued
- **Escalation**: After 3 failed retries, task auto-escalates to the `secretary` queue with `_escalated: true`
- **Stale recovery**: Secretary heartbeat monitors processing keys for stalled tasks

---

## Bugs Fixed (2026-03-20)

Three critical bugs were identified and fixed during the initial end-to-end pipeline test:

1. **Heartbeat queue competition** — All 5 HEARTBEAT.md files contained `mq.js take` commands that competed with the daemon for messages. Jarvis's heartbeat consumed secretary messages without relaying to Telegram. Fixed: all heartbeats changed to monitoring-only.

2. **Non-atomic take (message loss)** — `mq.js take` used two separate Redis commands (RPOP then SET). If SET timed out after RPOP, the message vanished. Fixed: Lua EVAL script for single-operation atomic take.

3. **RESP parser UTF-8 hang** — `setEncoding('utf8')` on the Redis socket made `buffer.length` return character count instead of byte count. Redis RESP uses byte lengths for bulk strings, so multi-byte UTF-8 characters caused the parser to think responses were always incomplete. The daemon hung permanently on any message with non-ASCII content. Fixed: raw `Buffer` handling with byte-accurate parsing.

4. **Dev skipping review pipeline** — Ultron used `dispatch.js done`, which publishes directly to `secretary` — skipping QA and Designer entirely. Fixed: added `dispatch.js handoff` command for Dev to route work to `qa` or `designer`. Updated Ultron's SOUL.md to use `handoff` instead of `done`.

5. **Secretary handler crash on varied payload shapes** — Agents sent `filesChanged` as `{}` (object) instead of `[]` (array), and `summary` as a JSON string instead of plain text. The secretary handler called `.join()` on a non-array and crashed. Fixed: type-checking in `buildSecretaryPrompt` — handles array, object, and string for `filesChanged`; auto-parses JSON-wrapped `summary`.

---

## Operational Lessons

**SOUL.md updates don't take effect in active sessions.** An agent's session caches the instructions it was started with. If you update SOUL.md while a session is running, the agent keeps following the old instructions. To force a reload, you must end the session (e.g., rename the `.jsonl` session file) so the next interaction starts fresh with the updated SOUL.md.

**Agents hallucinate state they haven't checked.** Jarvis reported "Snake game is with QA and Designer for review" on `/start` without querying any queue — it fabricated a plausible status. Agents must read actual queue state (via `mq.js status` or Redis) before reporting on task progress. Never trust an agent's claim about pipeline state unless it ran a command to check.

**Per-command process spawning doesn't scale for polling.** The original daemon spawned `node mq.js take <queue>` via `execSync` for each poll — 5 queues × every 2 seconds = ~150 new Node processes per minute, each opening a fresh TCP connection to Redis. Under load, connection timeouts cascaded. A single persistent TCP socket eliminated this entirely.

**`dispatch.js` commands must auto-ack.** Early versions required agents to manually call `mq.js ack` after dispatching. Agents forgot, leaving stale processing keys that blocked their queue. Now every dispatch command that routes to another agent (`handoff`, `pass`, `bugs`, `design-pass`, `design-fail`, `done`) calls `ack()` internally.

---

## Mem0 Memory Layer

Long-term memory for agents via the `@mem0/openclaw-mem0` plugin (self-hosted open-source mode). Agents use `memory_search` and `memory_store` tools to recall and save learnings across sessions.

### Architecture

```
Agent calls memory_search/memory_store
  └─▶ openclaw-mem0 plugin
        ├─ Embeddings: Ollama nomic-embed-text (local, 768 dims)
        ├─ Vector store: Redis Stack (port 6380, same instance as MQ)
        └─ LLM (fact extraction): Qwen3-30B-A3B via DeepInfra
```

- **Embeddings** run locally via Ollama — no API calls, no latency
- **Vector store** shares the Redis Stack instance with the MQ queues (separate key prefix `mem0:`)
- **LLM** is only used for extracting facts from conversations ("what's worth remembering"). Uses DeepInfra's `Qwen/Qwen3-30B-A3B` — cheap, fast, and compatible with `mem0ai`'s `response_format: json_object`
- **Per-agent isolation**: each agent gets its own userId namespace (`stark_agent_ultron`, `stark_agent_vision`, etc.)
- **Auto-recall/capture**: plugin auto-injects relevant memories before each agent turn and stores key facts after

### Config (`openclaw.json` → `plugins.entries.openclaw-mem0.config`)

```json
{
  "mode": "open-source",
  "userId": "stark",
  "autoRecall": true,
  "autoCapture": true,
  "topK": 5,
  "oss": {
    "embedder": {
      "provider": "ollama",
      "config": { "model": "nomic-embed-text:latest", "url": "http://localhost:11434", "embeddingDims": 768 }
    },
    "vectorStore": {
      "provider": "redis",
      "config": { "collectionName": "mem0_openclaw", "redisUrl": "redis://localhost:6380", "embeddingModelDims": 768 }
    },
    "llm": {
      "provider": "openai",
      "config": { "model": "Qwen/Qwen3-30B-A3B", "baseURL": "https://api.deepinfra.com/v1/openai", "apiKey": "..." }
    }
  }
}
```

### Bugs Fixed (2026-03-21)

Five issues were identified and fixed to get Mem0 working:

1. **Missing peer dependencies** — `mem0ai` v2.4.2 requires `ollama` and `redis` as peer deps for OSS mode, but they weren't installed. The import `mem0ai/oss` failed with `Cannot find module 'ollama'`. Fixed: `pnpm add ollama@^0.5.14 redis@^4.7.1`.

2. **Native binding not compiled** — `better-sqlite3` (used for memory history) needs a compiled `.node` binary. pnpm's content-addressable store didn't auto-rebuild it after install, so `new Memory()` crashed with `Could not locate the bindings file`. Fixed: `npm rebuild` from within the pnpm store path for `better-sqlite3`.

3. **Config key casing** — `openclaw.json` used snake_case keys (`redis_url`, `collection_name`, `api_key`, `openai_base_url`) but `mem0ai` v2.4.2 expects camelCase (`redisUrl`, `collectionName`, `apiKey`, `baseURL`). The SDK's `ConfigManager.mergeConfig` only normalizes some keys (embedder), not vectorStore or LLM. Result: Redis connected to wrong port (default 6379), API key was undefined. Fixed: changed all config keys to camelCase. Also added `embeddingModelDims: 768` to vectorStore config — `RedisDB` reads this for the index schema, but `_autoInitialize` only sets `dimension` (different key).

4. **LLM incompatibility** — Two models failed:
   - *Kimi-for-coding*: returns 403, only allows requests from coding agent clients (Claude Code, Kimi CLI, etc.)
   - *GLM 4.7 Flash*: puts JSON responses in `reasoning_content` instead of `content` when `response_format: json_object` is set. Also returns `tool_calls: []` (empty array, but truthy), causing `mem0ai`'s `generateResponse` to return an object instead of a string → `removeCodeBlocks()` crashes with `text.replace is not a function`
   - Fixed: switched to `Qwen/Qwen3-30B-A3B` via DeepInfra — returns proper JSON in `content`, `tool_calls: null`

5. **RediSearch filter syntax error** — The plugin's userId format `stark:agent:vision` (colons) broke the RediSearch TAG filter query `@user_id:{stark:agent:vision}`. Colons and dashes are special characters in RediSearch query syntax. Fixed: changed separator to underscore in `effectiveUserId` and `agentUserId` functions (`stark_agent_vision`).
