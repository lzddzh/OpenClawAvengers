---
name: redis-mq
description: Redis message queue for inter-agent communication in the virtual company setup. Use when sending tasks to another agent (publish), picking up incoming tasks (take), acknowledging completion (ack), reporting failure (nack), monitoring system health (status), or recovering stale tasks (recover). Queues: secretary, dev, qa, designer, ceo. All agents use this skill to hand off work.
---

# Redis MQ

Script: `~/.openclaw/skills/redis-mq/scripts/mq.js`

Redis: `127.0.0.1:6380` (dedicated `openclaw-redis` Docker container)

Queue names: `secretary` | `dev` | `qa` | `designer` | `ceo`

## Reliable Delivery (always use these)

```bash
# Send a task to another agent
node ~/.openclaw/skills/redis-mq/scripts/mq.js publish <queue> '<json>'

# Pick up a task (moves to processing — safe if you crash)
node ~/.openclaw/skills/redis-mq/scripts/mq.js take <queue>

# Block-wait for a task (instant pickup, no polling delay — preferred over take)
node ~/.openclaw/skills/redis-mq/scripts/mq.js wait <queue> [timeoutSec]
# Task done — clear from processing
node ~/.openclaw/skills/redis-mq/scripts/mq.js ack <queue>

# Task failed — requeue with error context (auto-escalates after 3 failures)
node ~/.openclaw/skills/redis-mq/scripts/mq.js nack <queue> '{"step":"...","error":"...","tried":"..."}'

# Save agent progress into the processing key (survives crash + recover)
node ~/.openclaw/skills/redis-mq/scripts/mq.js checkpoint <queue> '{"step":"...","filesChanged":[]}'
```

## Monitoring (for Secretary heartbeat)

```bash
# Full system health: queues + processing + stale detection
node ~/.openclaw/skills/redis-mq/scripts/mq.js status

# Recover stale tasks (>15 min in processing → requeue with checkpoint or escalate)
node ~/.openclaw/skills/redis-mq/scripts/mq.js recover

# Quick checks
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek <queue>
node ~/.openclaw/skills/redis-mq/scripts/mq.js list
```

## Task Lifecycle

```
publish → queue → take → processing → checkpoint (progress saved in Redis)
                                    → ack (done)
                                    → nack (retry, _errors[] accumulated)
                                    → stale 15min → recover → requeue (_progress preserved)
                                                            → (_retries ≥ 3) escalate to secretary
```

If an agent crashes mid-task, the task stays in `processing`. The Secretary's heartbeat runs `recover` to detect stale tasks and requeue them. Any `_progress` checkpoint saved via `mq.js checkpoint` comes back with the task automatically — no files, no hardcoded paths.

After 3 failures (nack or recover), the task auto-escalates to `secretary` with `_escalated: true`. Secretary forwards to `ceo` for diagnosis.

## Message Format (flat envelope)

All fields live at the top level. System fields use `_` prefix:

```json
{
  "_id": "auto",
  "_ts": "auto",
  "_from": "auto",
  "_retries": 0,
  "_errors": [],
  "_progress": null,
  "task": "what needs to be done",
  "project": "project name",
  "context": "any relevant details",
  "returnTo": "ceo",
  "parentTaskId": "...",
  "subtaskId": "..."
}
```

Agents read `task._errors` (prior failures), `task._progress` (prior progress). All payload fields (`task`, `project`, `subtaskId`, etc.) are at the top level.

## Full Architecture

See `~/.openclaw/docs/virtual-company.md` for:
- The full team roster and handoff flow
- Complete task JSON schemas for each handoff
- Reliability design (checkpointing, error accumulation, recovery)
- How to add a new agent
- Design decisions and rationale

See `references/roles.md` for the current handoff flow diagram and JSON examples.
