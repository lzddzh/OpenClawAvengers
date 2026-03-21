# OpenClaw — Multi-Agent Systems

## Native Inter-Agent Communication

OpenClaw has built-in agent-to-agent communication. No external MQ required for basic setups.

### Three Primitives

| Primitive | Type | Purpose |
|-----------|------|---------|
| `sessions_send` | Synchronous | Direct peer-to-peer messaging. Ping-pong up to `maxPingPongTurns` rounds (default 5). Agent can reply `REPLY_SKIP` to end. |
| `sessions_spawn` | Asynchronous | Spawn isolated child session. Returns immediately with `{ status, runId, childSessionKey }`. Results announced on completion. |
| `tools.agentToAgent` | Config gate | Must be enabled for inter-agent messaging. Disabled by default. |

### Configuration Required

```json5
{
  "tools": {
    "agentToAgent": {
      "enabled": true,
      "allow": ["secretary", "ceo", "dev", "qa", "designer"]
    },
    "sessions": {
      "visibility": "all"  // default "tree" — agents only see own sessions
    }
  }
}
```

### sessions_send Details

- Agent A sends message to Agent B's session
- Up to `maxPingPongTurns` rounds (0-5, default 5)
- Set to 0 for orchestrator pattern (one-shot dispatch)
- Return states: `ok`, `timeout`, `error`, `accepted`
- Config: `session.agentToAgent.maxPingPongTurns`

### sessions_spawn Details

- Creates isolated session: `agent:<agentId>:subagent:<uuid>`
- Non-blocking — returns immediately
- On completion, announces: result text, status, runtime, token stats, cost, session key
- **No cascading**: sub-agents cannot spawn further sub-agents (max depth configurable via `maxSpawnDepth`, default 1)
- Key params: `task`, `agentId`, `model`, `runTimeoutSeconds`, `sandbox`, `attachments`

### Sub-Agent Configuration

```json5
{
  "agents": {
    "defaults": {
      "subagents": {
        "model": "anthropic/claude-sonnet-4-5",
        "thinking": "low",
        "maxSpawnDepth": 2,          // default 1
        "maxChildrenPerAgent": 5,
        "maxConcurrent": 8,
        "runTimeoutSeconds": 900,    // 0 = no limit
        "archiveAfterMinutes": 60
      }
    }
  }
}
```

### Depth Levels

| Depth | Session Pattern | Can Spawn? |
|-------|-----------------|------------|
| 0 | `agent:<id>:main` | Always |
| 1 | `agent:<id>:subagent:<uuid>` | Only if maxSpawnDepth >= 2 |
| 2 | nested subagent | Never |

Sub-agents receive only `AGENTS.md` + `TOOLS.md` (no SOUL.md or identity docs).

### Native Comms Limitation: No Durable Task Recovery

If an agent times out or crashes mid-task with native `sessions_spawn`:
- Orchestrator gets `{ status: "timed out" }`
- The partial work context is in the transcript, but may be cleaned up
- Orchestrator must re-dispatch from scratch or parse the transcript
- **No automatic checkpoint/resume mechanism**
- **No guaranteed at-least-once delivery**

This is the primary reason to layer an external MQ (like Redis) on top — for durable task persistence, checkpoint/resume, and automatic recovery. See [virtual-company.md](virtual-company.md) for Stark's Redis MQ approach.

---

## Multi-Agent Patterns

### Coordinator-Specialist (Recommended)

One central agent receives all requests, decomposes, and delegates.

```
User → Secretary/Orchestrator (default agent)
         ├── sessions_send/spawn → Dev (implements)
         ├── sessions_send/spawn → QA (reviews)
         └── sessions_send/spawn → Designer (UX)
```

Rules:
- Coordinator gets `requireMention: false` (listens to all)
- Specialists get `requireMention: true`
- "Never delegate back to the agent that delegated to you"
- Coordinator owns persistent memory and aggregates results

### Tool Restrictions Per Agent

```json5
{
  "agents": {
    "list": [
      {
        "id": "dev",
        "tools": {
          "allow": ["exec", "read", "write", "edit", "apply_patch", "git"],
          "deny": ["browser", "canvas"]
        },
        "sandbox": { "mode": "all", "scope": "agent" }
      },
      {
        "id": "qa",
        "tools": {
          "allow": ["exec", "read", "sessions_send"],
          "deny": ["write", "edit"]
        }
      }
    ]
  }
}
```

### Recommended Workspace Files for Multi-Agent

| File | Purpose |
|------|---------|
| `SOUL.md` | WHO — identity, personality, role boundaries. Keep under 2,000 words. |
| `AGENTS.md` | HOW — operational rules, workflows, collaboration protocols. Largest file. |
| `USER.md` | Context about the user |
| `HEARTBEAT.md` | Periodic monitoring checklist |
| `ROLE-COLLAB-RULES.md` | Boundaries between roles (optional) |
| `TEAM-DIRECTORY.md` | Role-to-ID mappings (optional) |

### Anti-Loop Rules (include in SOUL.md)

- "Never delegate back to the agent that delegated to you"
- "Complete tasks yourself if you can — only delegate when clearly outside your expertise"
- Set `maxPingPongTurns: 0` for one-shot orchestration
- Track iteration rounds, escalate after 2-3 failed cycles

---

## Layered Architecture (Best Practice)

For production multi-agent setups, separate concerns into layers:

```
Layer 3: SOUL.md        → WHO the agent is (personality, role, decision logic)
Layer 2: Skill/Tool     → HOW agents communicate (typed commands, validated messages)
Layer 1: Infrastructure  → WHAT guarantees delivery (MQ, persistence, recovery)
```

**Layer 3 (SOUL.md)** should be clean role definitions — not bash command templates.
**Layer 2 (Skill)** should abstract the communication protocol into simple commands.
**Layer 1 (Transport)** should handle durability, checkpoints, recovery invisibly.

Encoding transport logic directly in SOUL.md creates bloated prompts and fragile routing. Push protocol details down into skills/tools.

---

## Community Projects

### Config-Only (drop into ~/.openclaw/)

| Project | Stars | What it is |
|---------|-------|-----------|
| [shenhao-stu/openclaw-agents](https://github.com/shenhao-stu/openclaw-agents) | ~286 | 9 agent configs + setup script. Clone → run script → agents added to openclaw.json |
| [raulvidis/openclaw-multi-agent-kit](https://github.com/raulvidis/openclaw-multi-agent-kit) | ~262 | 10 agent templates for Telegram supergroup. Manual copy. |
| [mergisi/awesome-openclaw-agents](https://github.com/mergisi/awesome-openclaw-agents) | ~1.2k | 177 SOUL.md templates across 24 categories. Pick and drop. |

### Companion Tools (run alongside OpenClaw)

| Project | Stars | What it is |
|---------|-------|-----------|
| [snarktank/antfarm](https://github.com/snarktank/antfarm) | ~2.2k | TypeScript CLI. YAML-defined sequential pipelines. SQLite + cron (15-min polling). 3 built-in workflows (feature-dev, security-audit, bug-fix). No real-time comms, no Telegram. |
| [abhi1693/openclaw-mission-control](https://github.com/abhi1693/openclaw-mission-control) | ~2.7k | Orchestration dashboard. WebSocket to Gateway. Work management + approval workflows. |

### Standalone Platforms (independent of OpenClaw)

| Project | Stars | What it is |
|---------|-------|-----------|
| [dataelement/Clawith](https://github.com/dataelement/Clawith) | ~1.6k | "OpenClaw for Teams" — separate Docker platform (FastAPI + React). Own agent model. Not an OpenClaw extension despite the name. |
| [uluckyXH/OpenMOSS](https://github.com/uluckyXH/OpenMOSS) | ~705 | Python FastAPI server. Planner/Executor/Reviewer/Patrol roles. OpenClaw agents call its API. Separate process. |
| [GreenSheep01201/claw-empire](https://github.com/GreenSheep01201/claw-empire) | ~803 | Pixel-art virtual office UI. 6 office packs. Kanban + meetings. Multi-provider. |

### ClawHub Skills

| Skill | Downloads | What it is |
|-------|-----------|-----------|
| [agent-team-orchestration](https://clawhub.ai/arminnaimi/agent-team-orchestration) | ~11k | Pure instruction skill (SKILL.md + 4 reference docs). 4 roles: Orchestrator, Builder, Reviewer, Ops. Uses native sessions_spawn/send. No infrastructure. |

---

## Antfarm vs. ClawHub Skill vs. Custom MQ — Comparison

| Dimension | Antfarm | ClawHub skill | Custom Redis MQ |
|-----------|---------|--------------|-----------------|
| **Transport** | SQLite + 15-min cron | Native sessions_spawn/send | Redis Stream (real-time) |
| **Latency** | ~15 min between steps | Sub-second | Sub-second |
| **Topology** | Sequential pipeline | Orchestrator → specialists | Any-to-any |
| **Parallel dispatch** | No | Yes (via spawn) | Yes |
| **Task recovery** | SQLite state machine | None (LLM re-dispatches) | Checkpoint + recover |
| **Memory** | Git history + progress.txt | None built-in | Mem0 (Redis vectors) |
| **Telegram** | No | Yes | Yes |
| **Determinism** | High (YAML-defined) | Low (LLM-decided) | High (code-driven) |
| **Infrastructure** | SQLite only | None | Redis Stack |
| **SOUL.md bloat** | Low | Low | High (MQ commands inline) |
| **Install** | `curl \| bash` | `clawhub install` | Custom scripts |

---

## Docs & Resources

### Official
- https://docs.openclaw.ai/concepts/multi-agent
- https://docs.openclaw.ai/tools/subagents
- https://docs.openclaw.ai/gateway/heartbeat

### Tutorials
- [Deterministic Multi-Agent Dev Pipeline (DEV)](https://dev.to/ggondim/how-i-built-a-deterministic-multi-agent-dev-pipeline-inside-openclaw-and-contributed-a-missing-4ool)
- [5-Agent Collaborative OS (DEV)](https://dev.to/behruamm/i-built-a-5-agent-ai-collaborative-operating-system-with-openclaw-a-full-technical-breakdown-35gj)
- [Agent-to-Agent Communication (Medium)](https://medium.com/@chen.yang_50796/teaching-ai-agents-to-talk-to-each-other-inter-agent-communication-in-openclaw-736e60310005)
- [Multi-Agent Team in Telegram (Substack)](https://zerofuturetech.substack.com/p/build-a-multi-agent-openclaw-team)
- [Multi-Agent Orchestration Guide](https://zenvanriel.com/ai-engineer-blog/openclaw-multi-agent-orchestration-guide/)
- [SOUL.md Complete Guide](https://openclaws.io/blog/openclaw-soul-md-guide)
