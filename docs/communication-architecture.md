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
