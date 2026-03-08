# Virtual Company — Architecture & Operations Guide

A multi-agent software team built on OpenClaw. Each agent has a dedicated role, a Redis queue, and a workspace with a SOUL.md that defines who they are.

---

## The Team

| Agent | OpenClaw ID | Identity | Queue | Telegram Bot | Responsibility |
|---|---|---|---|---|---|
| Secretary | `main` | 🦾 Jarvis | `secretary` | `@jarvis_starks_bot` (default) | Only user-facing agent. Relays between user and CEO. |
| CEO | `steve` | 🦅 Steve Rogers | `ceo` | _(internal only)_ | The brain. Plans, breaks down, schedules, monitors, adapts, ships. |
| Developer | `ultron` | 🤖 Ultron | `dev` | `@ultron_starks_bot` | Writes code. Implements subtasks from CEO. |
| QA Engineer | `vision` | 👁️ Vision | `qa` | `@vision_starks_bot` | Code review: correctness, security, edge cases. Reports to CEO. |
| Designer | `natasha` | 🎨 Natasha | `designer` | _(internal only)_ | UX/UI design + review. Reports to CEO. |

All agents run **Kimi-K2.5** via DeepInfra (`deepinfra/moonshotai/Kimi-K2.5`).

---

## Task Flow (CEO-driven parallel orchestration)

The CEO is the brain. All feature requests go to CEO first. CEO plans, breaks down, dispatches, monitors, adapts, and releases.

### The Happy Path

```
User (Telegram)
  └─▶ Secretary relays to CEO
        └─▶ CEO analyzes, breaks down, creates execution plan
              │
              ├─▶ CEO sends plan to User for confirmation (via Secretary)
              │     └─▶ User approves (or chooses from options if vague)
              │
              ├─▶ [dev] Subtask 1: backend work          ← dispatched immediately
              ├─▶ [designer] Subtask 2: design UI mockup  ← dispatched immediately (parallel!)
              │
              │   ... CEO monitors, subtasks 1 & 2 complete ...
              │
              ├─▶ [dev] Subtask 3: implement UI (needs 1+2) ← dispatched when ready
              ├─▶ [qa] Review subtask 1                      ← dispatched when subtask 1 done
              │
              │   ... CEO routes QA/Designer results, handles feedback loops ...
              │
              └─▶ All subtasks done → CEO releases
                    └─▶ [secretary] → User notified ✓
```

### CEO as Project Manager

**Planning:**
- Assesses task complexity and estimates effort
- Breaks large tasks into subtasks with dependency graph
- Identifies what can run in parallel to maximize throughput

**Scheduling:**
- Dispatches all subtasks that have no pending dependencies
- When a subtask completes, checks what's unlocked → dispatches next batch
- Keeps Dev, QA, and Designer all busy whenever possible

**Monitoring:**
- Tracks all subtask status in plan files (`~/.openclaw/agents/steve/workspace/plans/`)
- Runs `mq.js status` on every heartbeat to check system health
- Sends progress updates to Secretary for long tasks

**Adapting:**
- Subtask failing? → Try different approach or break it down further
- Agent stuck? → Reassign or simplify
- Unexpected dependency? → Update plan, re-schedule
- Everything failing? → Ask user via Secretary

### Parallel Scheduling Example

```
Feature: "Add analytics dashboard with user behavior tracking"

Timeline:
  T0: [dev] Add Clarity script       [designer] Design dashboard layout
  T1: [qa]  Review Clarity script     [dev]      Implement dashboard (after design ready)
  T2: [designer] Review dashboard UX  [dev]      Fix QA bugs from Clarity
  T3: CEO reviews all findings → Release
```

Instead of linear Dev→QA→Designer→CEO (slow), CEO runs independent work in parallel.

### Feedback Loops

All results flow back to CEO. CEO decides routing:

```
[qa] reports bugs → CEO sends back to [dev] with specific bugs → [qa] reviews fix
[designer] reports UX issues → CEO sends back to [dev] → [qa] reviews → [designer] re-checks
```

CEO controls all loops. No agent routes to another agent — they all report to CEO, CEO dispatches.

### Loop Limits

| Situation | Limit | When exceeded |
|---|---|---|
| QA ↔ Dev on one subtask | 2 rounds | CEO accepts with known issues or restructures |
| Designer ↔ Dev on one subtask | 2 rounds | CEO decides: ship or simplify |
| Full task iterations | 3 | CEO ships with known issues or escalates to user |

### Escalation Flow

```
Agent nack × 3 → auto-escalates to [secretary]
Secretary → forwards to [ceo]
CEO diagnoses:
  ├─▶ Too complex → breaks into smaller subtasks
  ├─▶ Wrong approach → rewrites subtask with new strategy
  ├─▶ External blocker → asks user via [secretary]
  └─▶ Repeated failure → simplifies or accepts partial result
```

### CEO Communication with User (via Secretary)

```json
{"status": "done",     "summary": "...", "knownIssues": [...]}      // release
{"status": "progress", "summary": "2/4 done. Dev on subtask 3..."}  // progress update
{"status": "blocked",  "reason": "...", "recommendedAction": "..."}  // needs human
{"status": "question", "question": "...", "context": "..."}          // needs user input
```

---

## Infrastructure

### Redis Message Queue

**Script:** `~/.openclaw/skills/redis-mq/scripts/mq.js`
**Redis:** `127.0.0.1:6380` — dedicated `openclaw-redis` Docker container (Redis Stack)
**No npm deps** — pure Node.js net socket.

#### Commands

```bash
# Send a task (auto-notifies agent — see "Auto-Notify" below)
node ~/.openclaw/skills/redis-mq/scripts/mq.js publish <queue> '<json>'

# Send a task without triggering a heartbeat
node ~/.openclaw/skills/redis-mq/scripts/mq.js publish <queue> '<json>' --no-notify

# Pick up a task (safe: moves to processing key, recoverable on crash)
node ~/.openclaw/skills/redis-mq/scripts/mq.js take <queue>

# Save progress during work (stored in Redis, survives crash + recover)
node ~/.openclaw/skills/redis-mq/scripts/mq.js checkpoint <queue> '{"step":"...","filesChanged":[...]}'

# Task done — clears processing
node ~/.openclaw/skills/redis-mq/scripts/mq.js ack <queue>

# Task failed — requeues with error context (escalates after 3 failures)
node ~/.openclaw/skills/redis-mq/scripts/mq.js nack <queue> '{"step":"...","error":"...","tried":"..."}'

# System health (Secretary heartbeat uses this)
node ~/.openclaw/skills/redis-mq/scripts/mq.js status
node ~/.openclaw/skills/redis-mq/scripts/mq.js recover

# Inspect
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek <queue>
node ~/.openclaw/skills/redis-mq/scripts/mq.js list
```

#### Task Lifecycle

```
publish ──▶ queue ──▶ take ──▶ processing ──▶ checkpoint (progress saved in Redis)
                                           ──▶ ack  (done, clears)
                                           ──▶ nack (requeue + _errors[] accumulated)
                                           ──▶ stale >15min ──▶ recover ──▶ requeue (_progress preserved)
                                                                           ──▶ (_retries ≥ 3) escalate to secretary
```

#### Auto-Notify on Publish

Every `publish` automatically triggers an immediate heartbeat via `openclaw system event --mode now`. This wakes the target agent so it picks up the task right away instead of waiting for the next 5-minute heartbeat cycle.

- **How it works:** After the LPUSH succeeds, `mq.js` spawns a detached `openclaw system event --text "queue:<name>" --mode now` process. Fire-and-forget — never blocks the caller, silently ignores errors.
- **Opt out:** Pass `--no-notify` to skip the heartbeat trigger (e.g., batch publishing, testing).
- **No code changes needed in agents:** The notify is built into `mq.js` itself, so every agent benefits automatically when publishing to another agent's queue.

**Critical ordering rule: publish result first, ack second.**
If you ack first and crash before publishing, the result is lost forever — the task was removed from processing but the result never reached the next queue. If you publish first and crash before acking, the task stays in processing, gets recovered, and may produce a duplicate (recoverable). Always: publish → ack.

**Single-slot processing:** Each queue has ONE processing key. If you `take` a second task before acking the first, the first task's processing state is silently overwritten. Always: take → process → ack → take next.

#### Message Format (flat envelope)

Every task published gets a flat envelope. System fields use `_` prefix, payload fields sit at the top level:
```json
{
  "_id": "auto-generated",
  "_ts": "2026-03-07T...",
  "_from": "agent-id",
  "_retries": 0,
  "task": "what needs to be done",
  "project": "splitfree",
  "returnTo": "ceo",
  "parentTaskId": "...",
  "subtaskId": "..."
}
```

Fields added by the system over a task's lifetime:
- `_processingStarted` — timestamp when `take` was called
- `_retries` — incremented on each `nack` or `recover`
- `_errors[]` — accumulated error context from each `nack`, each entry: `{attempt, ts, error}`
- `_progress` — saved by `checkpoint` command, preserved across `recover` (cleared on `nack`)
- `_escalated: true` / `_escalationReason` — set when `_retries` ≥ 3
- `_recoveredAt` — set by `recover` when requeuing a stale task

Agents access fields directly: `task.task`, `task._errors`, `task._progress`, etc. No nesting.

### Playwright QA Skill

**Script:** `~/.openclaw/skills/playwright-qa/scripts/visual-test.js`
Used by Vision (QA) and Natasha (Designer) for visual testing.

```bash
# Screenshot a URL
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js screenshot <url> /tmp/out.png [selector]

# Run a user flow (JSON steps: click, fill, navigate, wait)
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js flow <url> <flow.json> /tmp/output-dir/

# Check if selector exists
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js check <url> <selector>

# Capture console errors
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js console <url>
```

See `~/.openclaw/skills/playwright-qa/references/flow-format.md` for flow JSON schema.

---

## Agent Workspaces

Each agent's workspace contains:

```
SOUL.md       — Who the agent is, their role, rules, decision logic
HEARTBEAT.md  — What to do on each heartbeat (queue check + task handling)
TOOLS.md      — Tool reference (cliclick, screencapture, mq.js commands)
```

Note: Checkpoint state is stored in Redis via `mq.js checkpoint`, not in files. No `checkpoint.json` needed.

| Agent | Workspace Path |
|---|---|
| Secretary | `~/.openclaw/workspace/` |
| Ultron (Dev) | `~/.openclaw/agents/ultron/workspace/` |
| Vision (QA) | `~/.openclaw/agents/vision/workspace/` |
| Natasha (Designer) | `~/.openclaw/agents/natasha/workspace/` |
| Steve (CEO) | `~/.openclaw/agents/steve/workspace/` |

---

## Reliability

### Checkpointing (Redis-based)

Agents save progress directly into the Redis processing key:
```bash
node mq.js checkpoint dev '{"step":"wrote analytics.ts","filesChanged":["src/analytics.ts"]}'
```

Progress is stored in the `_progress` field of the processing key. If the agent crashes:
1. Secretary's heartbeat runs `recover`
2. `recover` finds the stale processing key (>15 min)
3. The task is requeued with `_progress` preserved
4. The next agent reads `task._progress` and resumes from where the previous agent left off

No checkpoint files. No hardcoded paths. Single source of truth in Redis.

### Error Context Accumulation

When a task fails, agents include what went wrong:
```bash
node mq.js nack dev '{"step":"write tests","error":"Cannot find module vitest","tried":"used import, used require"}'
```

On retry, `task._errors[]` contains the full failure history. Each entry: `{attempt, ts, error}`. Agents are instructed to read it and try a **different approach** — not repeat the same failure.

On `nack`, `_progress` is cleared (it's stale after a failure). On `recover`, `_progress` is preserved (the agent was interrupted, not failing).

### Recovery Checklist

If the system seems stuck:
```bash
# 1. Check what's in flight
node ~/.openclaw/skills/redis-mq/scripts/mq.js status

# 2. Recover anything stale (>15 min in processing)
node ~/.openclaw/skills/redis-mq/scripts/mq.js recover

# 3. Check individual queues
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek dev
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek qa
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek designer
node ~/.openclaw/skills/redis-mq/scripts/mq.js peek ceo

# 4. Nuclear option — clear a stuck queue (task lost)
node ~/.openclaw/skills/redis-mq/scripts/mq.js clear <queue>
```

---

## Configuration

**Main config:** `~/.openclaw/openclaw.json`

**Model:** All agents use `deepinfra/moonshotai/Kimi-K2.5` (262K context, native vision, $0.45/$2.25 per M tokens)

**DeepInfra API key** is stored in `openclaw.json` under `models.providers.deepinfra.apiKey`.

**Redis** — dedicated container `openclaw-redis` on `127.0.0.1:6380`.
- Image: `redis/redis-stack-server:latest` (includes RediSearch for vector search)
- Data persisted to `~/.openclaw/redis/data/` (saves every 10 min or 100 writes)
- Starts automatically on Docker boot (`--restart unless-stopped`)
- Used by both MQ (LIST + STRING keys) and Mem0 memory layer (vector search)
- If it's not running:
```bash
docker start openclaw-redis
# or recreate from scratch:
docker run -d --name openclaw-redis --restart unless-stopped \
  -p 6380:6379 -v ~/.openclaw/redis/data:/data \
  -e REDIS_ARGS="--save 600 1 --save 60 100" \
  redis/redis-stack-server:latest
```

---

## Scripts & Utilities

All scripts live in `~/.openclaw/scripts/`.

---

### `mq-watch.js` — Read-only MQ monitor

**Path:** `~/.openclaw/scripts/mq-watch.js`
**Safe:** Uses only Redis read commands (`KEYS`, `LLEN`, `LRANGE`, `GET`). Cannot mutate the queue.

Displays a formatted dashboard of all queue depths, in-flight tasks, checkpoint progress, retry counts, and stale warnings.

```bash
# Single snapshot
node ~/.openclaw/scripts/mq-watch.js

# Live dashboard (refresh every 5s)
node ~/.openclaw/scripts/mq-watch.js --watch

# Custom refresh interval
node ~/.openclaw/scripts/mq-watch.js --watch 10

# Show full task payload + preview queued items
node ~/.openclaw/scripts/mq-watch.js --full

# Focus on one agent's queue
node ~/.openclaw/scripts/mq-watch.js --agent ceo

# Combine flags
node ~/.openclaw/scripts/mq-watch.js --watch --full --agent ceo
```

**Output includes:**
- **In-flight:** agent name, elapsed time, `_progress` checkpoint status, retry count, stale alert (>15 min)
- **Queues:** depth per agent, `●` indicator when the agent is actively processing
- **Stale alert:** lists any task stuck >15 min with a hint to run `mq.js recover`

---

### `set-model.js` — Switch agent model(s)

**Path:** `~/.openclaw/scripts/set-model.js`

Edits `openclaw.json` to change the model used by one or all agents. Automatically backs up the config to `openclaw.json.bak` before writing.

```bash
# Show current model assignments
node ~/.openclaw/scripts/set-model.js list

# Set all agents + default to Kimi-K2.5
node ~/.openclaw/scripts/set-model.js all kimi

# Set all agents to MiniMax-M2.5
node ~/.openclaw/scripts/set-model.js all mimax

# Set a single agent to a different model
node ~/.openclaw/scripts/set-model.js agent ultron mimax

# Full model ID also accepted
node ~/.openclaw/scripts/set-model.js all deepinfra/moonshotai/Kimi-K2.5
```

**Model aliases:**

| Alias | Resolves to |
|---|---|
| `kimi` | `deepinfra/moonshotai/Kimi-K2.5` |
| `mimax` | `deepinfra/MiniMaxAI/MiniMax-M2.5` |

Changes take effect after restarting OpenClaw.

---

## Adding a New Agent

1. **Create workspace:**
   ```bash
   mkdir -p ~/.openclaw/agents/<name>/workspace ~/.openclaw/agents/<name>/agent
   ```

2. **Write SOUL.md and HEARTBEAT.md** — define the agent's role, queue, and heartbeat logic. Mirror the structure of existing agents.

3. **Register in `openclaw.json`** under `agents.list`:
   ```json
   {
     "id": "<name>",
     "workspace": "/Users/stark/.openclaw/agents/<name>/workspace",
     "agentDir": "/Users/stark/.openclaw/agents/<name>/agent",
     "model": "deepinfra/moonshotai/Kimi-K2.5",
     "identity": { "name": "Display Name", "emoji": "🔧" }
   }
   ```

4. **If the agent needs Telegram** (user-facing): create a bot via BotFather, add to `channels.telegram.accounts`, and add a binding in `bindings[]`.

5. **Update roles.md** (`~/.openclaw/skills/redis-mq/references/roles.md`) with the new agent's queue and its position in the handoff flow.

6. **Sync skills to global install:**
   ```bash
   cp -r ~/.openclaw/skills/redis-mq /opt/homebrew/lib/node_modules/openclaw/skills/
   ```

---

## Task JSON Reference

Key fields:
- **`parentTaskId`** — links subtasks back to the original feature request
- **`subtaskId`** — unique ID for each subtask within a plan
- **`returnTo`** — always `ceo` (all results go back to CEO). CEO decides next routing.
- **`type`** — message type: `feature`, `dev-result`, `qa-review`, `design-spec`, `design-review`, `question`

### Secretary → CEO (new feature request)
```json
{
  "type": "feature",
  "task": "Add analytics dashboard with user behavior tracking",
  "project": "splitfree",
  "projectPath": "~/my_projects/splitfree",
  "context": "React + Ionic + Vite. Use Microsoft Clarity.",
  "priority": "normal"
}
```

### CEO → Dev (subtask dispatch)
```json
{
  "task": "Add Clarity tracking script to index.html and create analytics.ts helper",
  "parentTaskId": "abc",
  "subtaskId": "abc-1",
  "project": "splitfree",
  "projectPath": "~/my_projects/splitfree",
  "context": "Clarity project ID: abc123. See docs at clarity.ms",
  "returnTo": "ceo"
}
```

### CEO → Designer (design task — parallel with dev)
```json
{
  "type": "design",
  "task": "Design analytics dashboard layout: what metrics to show, layout, components, states",
  "parentTaskId": "abc",
  "subtaskId": "abc-2",
  "project": "splitfree",
  "context": "Existing app uses Ionic + React. Dark theme. See existing pages for style reference.",
  "returnTo": "ceo"
}
```

### Dev → CEO (subtask completed)
```json
{
  "parentTaskId": "abc",
  "subtaskId": "abc-1",
  "type": "dev-result",
  "devResult": "Added Clarity script to index.html, created analytics.ts with trackEvent helper",
  "filesChanged": ["apps/web/index.html", "apps/web/src/analytics.ts"]
}
```

### CEO → QA (code review request)
```json
{
  "type": "qa-review",
  "task": "Review Clarity integration: check script loads, events fire, no console errors",
  "parentTaskId": "abc",
  "subtaskId": "abc-1",
  "devResult": "...",
  "filesChanged": ["apps/web/index.html", "apps/web/src/analytics.ts"],
  "returnTo": "ceo"
}
```

### QA → CEO (review results)
```json
{
  "parentTaskId": "abc",
  "subtaskId": "abc-1",
  "type": "qa-review",
  "qaFindings": {
    "status": "pass",
    "bugs": [],
    "notes": ["Consider error boundary around analytics init"],
    "filesReviewed": ["apps/web/index.html", "apps/web/src/analytics.ts"]
  }
}
```

### CEO → Designer (UX review request)
```json
{
  "type": "design-review",
  "task": "Review dashboard UX: flow, clarity, states, consistency",
  "parentTaskId": "abc",
  "subtaskId": "abc-3",
  "devResult": "...",
  "returnTo": "ceo"
}
```

### Designer → CEO (design spec or review results)
```json
{
  "parentTaskId": "abc",
  "subtaskId": "abc-2",
  "type": "design-spec",
  "designSpec": {
    "layout": "2-column: left sidebar with metric selectors, right main area with charts",
    "components": ["MetricSelector", "TimeRangeFilter", "ChartCard", "StatsRow"],
    "userFlow": "User opens dashboard → sees overview → clicks metric → drills down",
    "states": {"loading":"skeleton cards","empty":"onboarding prompt","error":"retry button"}
  }
}
```

### CEO → Secretary (release / progress / blocked / question)
```json
{"status": "done", "summary": "...", "knownIssues": [...], "filesChanged": [...]}
{"status": "progress", "summary": "2/4 subtasks done. Dev building dashboard...", "estimatedRemaining": "~30 min"}
{"status": "blocked", "reason": "...", "recommendedAction": "..."}
{"status": "question", "question": "Should dashboard show real-time or daily aggregates?", "context": "..."}
```

### CEO Execution Plan (file-based, in `plans/<taskId>.json`)
```json
{
  "parentTaskId": "abc",
  "task": "Add analytics dashboard with user behavior tracking",
  "project": "splitfree",
  "projectPath": "~/my_projects/splitfree",
  "createdAt": "2026-03-07T10:00:00Z",
  "status": "in_progress",
  "estimatedEffort": "medium (~1.5 hours)",
  "strategy": "Dev adds Clarity script while Designer creates dashboard layout. Once both ready, Dev implements dashboard. QA reviews each piece as it completes.",
  "subtasks": [
    {
      "id": "abc-1",
      "task": "Add Clarity tracking script to index.html",
      "assignee": "dev",
      "status": "in_review",
      "dependsOn": [],
      "estimatedMinutes": 15,
      "dispatchedAt": "2026-03-07T10:01:00Z",
      "completedAt": "2026-03-07T10:12:00Z",
      "result": {"devResult": "...", "filesChanged": ["index.html"]}
    },
    {
      "id": "abc-2",
      "task": "Design dashboard layout and components",
      "assignee": "designer",
      "status": "done",
      "dependsOn": [],
      "estimatedMinutes": 20,
      "dispatchedAt": "2026-03-07T10:01:00Z",
      "completedAt": "2026-03-07T10:18:00Z",
      "result": {"designSpec": {"layout": "...", "components": [...]}}
    },
    {
      "id": "abc-3",
      "task": "Implement dashboard using Natasha's design spec",
      "assignee": "dev",
      "status": "pending",
      "dependsOn": ["abc-1", "abc-2"],
      "estimatedMinutes": 30
    }
  ]
}
```

Plans live in `~/.openclaw/agents/steve/workspace/plans/`. Active plans drive CEO's heartbeat scheduling. Completed plans move to `plans/done/`.

---

## Design Decisions

**Why does CEO receive features first, not Dev?**
Because a project manager who plans before execution beats a developer who starts coding immediately. CEO can parallelize work, estimate effort, identify blockers early, and keep all agents busy simultaneously.

**Why CEO-driven routing instead of agent-to-agent?**
Central routing gives CEO full visibility. He sees all results, decides routing, tracks iterations. No agent is a dead end — everything flows through CEO. This also lets CEO consolidate feedback (QA bugs + Designer issues) into one Dev dispatch instead of ping-ponging.

**Why file-based plans instead of Redis state?**
Plans survive agent crashes without Redis. CEO reads plan files on every heartbeat to know what's in flight. Simple, debuggable (you can `cat` a plan), no extra infrastructure.

**Why parallel dispatch?**
Sequential (Dev → QA → Designer) wastes capacity. While Dev codes backend, Designer can work on UI mockup. While QA reviews subtask 1, Dev starts subtask 2. CEO's job is to keep everyone busy.

**Why does the CEO monitor on every heartbeat?**
A CEO who only reacts to finished work can't catch problems early. If a subtask has been in Dev for 20 minutes, CEO can check if it's stuck. If a loop is spinning, CEO can break it. Proactive > reactive.

**Why Redis MQ instead of direct agent-to-agent calls?**
Decouples agents. An agent can crash mid-task and the task isn't lost. The processing queue pattern (`take`/`ack`/`nack`) guarantees at-least-once delivery.

**Why sequential (QA → Designer → CEO) instead of parallel?**
Simpler state management. No need to track "waiting for both QA and Designer." QA findings are available to Natasha when she reviews, which makes her UX assessment richer. CEO sees the full picture in one message.

**Why does all routing go through CEO, even QA bugs?**
Central routing gives CEO full visibility into every feedback loop. CEO can consolidate multiple findings (QA bugs + Designer issues) into one Dev dispatch instead of ping-ponging. CEO tracks loop counts and decides when to stop iterating. No agent routes to another directly — they all report to CEO.

**Why does error context accumulate in `task._errors[]`?**
So each retry agent can see the full failure history and avoid repeating the same approach. A task that failed 3 times with the same error is a signal to try something fundamentally different.

**Why flat message envelope with `_` prefixed system fields?**
The old nested format (`task.message.task`) was confusing. With flat messages, agents access `task.task`, `task.project`, `task._errors` directly. System fields use `_` prefix to avoid collision with payload fields.

**Why Redis-based checkpoints instead of files?**
File-based checkpoints required `recover` to know every agent's workspace path and match checkpoint `taskId` to the envelope `_id`. Error-prone and tightly coupled. Now `checkpoint` writes `_progress` directly into the processing key in Redis. `recover` just requeues the key — progress comes along automatically. Single source of truth.

**Why Redis Stack instead of plain Redis?**
Redis Stack includes the RediSearch module, which provides vector search. This enables Mem0 (the memory layer) to use the same Redis instance for both MQ and vector storage. One less service to manage.

**Why are Steve and Natasha internal-only (no Telegram)?**
They don't need to talk to the user. All user communication flows through Secretary. If you want to DM them on Telegram, create bots via BotFather and add them to `channels.telegram.accounts`.

---

## Memory Layer (Mem0) — WORKING

### Architecture

Agents have 4 tiers of memory:

| Tier | Where | Scope | Lifespan |
|---|---|---|---|
| Working memory | Active conversation context | Current task | Session (disposable) |
| Checkpoint | Redis `_progress` field | Current task | Until `ack` or `nack` |
| Episodic memory | Mem0 (run_id scoped) | One feature/task | Until task ships |
| Semantic memory | Mem0 (long-term) | Per agent or project | Permanent |
| Procedural memory | SOUL.md | Per agent | Rarely changes |

### How It Works

**At task start — recall:**
```bash
# Agent-specific knowledge (how I work, past approaches)
node ~/.openclaw/skills/mem0/scripts/mem0.js search "<task description>" --agent ultron --project splitfree
# Project-wide knowledge (codebase facts anyone might need)
node ~/.openclaw/skills/mem0/scripts/mem0.js search "<task description>" --project splitfree
```

**During work — memorize incrementally:**
```bash
# When discovering something about the codebase
node mem0.js add "SegmentClient singleton at src/lib/segment.ts" --project splitfree
# When learning a personal pattern
node mem0.js add "ionViewDidEnter fires after useEffect in Ionic" --agent ultron --project splitfree
```

**After task — context becomes disposable:**
Key knowledge was extracted to Mem0 during work. The conversation history (working memory) can be discarded. Next session starts fresh with Mem0 recall instead of re-reading files.

### Memory Scoping

- `--agent <id>` → Agent-specific (maps to Mem0 `agentId`). Personal knowledge, techniques, past failures.
- `--project <id>` → Project-wide (maps to Mem0 `userId`). Codebase facts, conventions, file locations. Accessible to all agents.
- `--run <id>` → Task-scoped (maps to Mem0 `runId`). What happened in a specific feature task. Archived when task ships.

Dev doesn't search QA's personal memories. Cross-agent knowledge goes through task messages (CEO embeds context when dispatching).

### Implementation Status

**Working:**
- `~/.openclaw/skills/mem0/scripts/mem0.js` — CLI with `add`, `search`, `get-all`, `delete`, `clear`
- Redis Stack with RediSearch vector module (port 6380)
- Ollama `nomic-embed-text` for local embeddings (768 dims, free)
- DeepInfra Kimi-K2.5 for LLM fact extraction (same model as agents)

**Patched Issues (3 patches in `node_modules/mem0ai/dist/oss/index.{js,mjs}`, lost on reinstall):**
1. **`tool_calls` empty array is truthy** — DeepInfra returns `tool_calls: []`. Fix: `if (response.tool_calls?.length)` (4 occurrences).
2. **RediSearch empty index search** — KNN with TAG filter on empty index fails. Fix: wrapped dedup search in try/catch in `addToVectorStore`.
3. **KNN hybrid query syntax (DIALECT 2)** — `${filterExpr} =>[KNN ...]` fails; needs parens: `(${filterExpr})=>[KNN ...]`. This was the root cause of search failures and the "empty results" bug in `add`.

Patches only exist in the pnpm-symlinked copy. **TODO:** Persist via `patch-package`.

**Known issues:**
- **Hyphenated scope names break RediSearch TAG queries** — use simple names (e.g. `splitfree` not `split-free`)
- **Kimi-K2.5 is slow (~20-40s per add)** — reasoning model, but works correctly with mem0ai's 4096 max_tokens

**Not yet wired:**
- Agent SOUL.md files don't yet include Mem0 recall/memorize instructions
- CEO doesn't yet store cross-cutting memories after subtask completion
- No proactive context cutoff mechanism (architecture naturally bounds via task size)

### Config

```
Skill dir:   ~/.openclaw/skills/mem0/
Script:      ~/.openclaw/skills/mem0/scripts/mem0.js
Package:     mem0ai@2.2.4 + ollama@0.6.3 + openai
Embeddings:  Ollama nomic-embed-text:latest (local, 768 dims)
LLM:         DeepInfra Kimi-K2.5 (OpenAI-compatible, cloud)
Vector DB:   Redis Stack on port 6380 (same instance as MQ)
```
