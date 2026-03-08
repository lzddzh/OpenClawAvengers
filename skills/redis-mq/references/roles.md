# Virtual Company Roles & Handoff Flow

## Agents & Queues

| Agent | OpenClaw ID | Queue | Responsibility |
|---|---|---|---|
| Secretary | main | `secretary` | Relay between user and CEO. Only user-facing agent. |
| CEO | steve | `ceo` | The brain. Plans, dispatches, monitors, adapts, releases. |
| Developer | ultron | `dev` | Writes code. Implements subtasks from CEO. |
| QA | vision | `qa` | Code review. Reports findings to CEO. |
| Designer | natasha | `designer` | UX design + review. Reports findings to CEO. |

## Flow: CEO-driven parallel orchestration

```
User → Secretary → [ceo] CEO plans & breaks down
                           │
                           ├─▶ [dev] subtask 1         ← dispatched now
                           ├─▶ [designer] subtask 2     ← dispatched now (parallel!)
                           │
                           │   CEO monitors...
                           │
                           ├─▶ [qa] review subtask 1    ← when subtask 1 done
                           ├─▶ [dev] subtask 3           ← when subtask 1+2 done
                           │
                           │   CEO handles feedback loops...
                           │
                           └─▶ all done → [secretary] → User ✓
```

**All results go back to CEO.** CEO decides all routing. No agent talks to another directly.

## CEO's 5 Phases

1. **Receive & Plan** — assess complexity, estimate effort, break into subtasks with dependency graph
2. **Dispatch** — send subtasks to agents. Parallelize where no dependencies.
3. **Monitor** — check progress, route QA/Designer results, handle feedback loops
4. **Adapt** — when things fail: retry, break down further, try different approach, or ask user
5. **Release** — ship it, ship with known issues, or escalate to user

## Feedback Loops (CEO-controlled)

```
[qa] reports bugs → CEO routes to [dev] with bugs → CEO routes fix to [qa]
[designer] reports UX issues → CEO routes to [dev] → CEO routes fix to [qa] → [designer]
```

**Loop limits:**
- QA ↔ Dev: max 2 rounds per subtask, then CEO accepts or restructures
- Designer ↔ Dev: max 2 rounds per subtask
- Full task iterations: max 3, then CEO ships with known issues or escalates

## Escalation Flow

```
Agent nack × 3 → auto-escalates to [secretary]
Secretary → forwards to [ceo]
CEO diagnoses → adjusts plan → re-dispatches or escalates to user
```

## Key Fields

- **`parentTaskId`** — links subtask to parent feature
- **`subtaskId`** — unique subtask ID within a plan
- **`returnTo`** — always `ceo`. All results go back to CEO.
- **`type`** — `feature`, `dev-result`, `qa-review`, `design-spec`, `design-review`, `question`

See `~/.openclaw/docs/virtual-company.md` for full JSON schemas and plan format.

## Message Format (flat envelope)

System fields use `_` prefix. Payload at top level:
```
_id, _ts, _from, _retries, _errors[], _progress, _processingStarted, _escalated
task, project, projectPath, subtaskId, parentTaskId, returnTo, type, ...
```

## Checkpoint (Redis-based)

```bash
node mq.js checkpoint <queue> '{"step":"...","filesChanged":[...]}'
```

Stored in `_progress` field of the processing key. Preserved on `recover`, cleared on `nack`.

## Error Context in nack

Always include error context when nacking:
```bash
node mq.js nack <queue> '{"step":"...","error":"...","tried":"..."}'
```

`_errors[]` accumulates across retries. On retry, read `task._errors` and try a different approach.

## Critical Ordering Rules

1. **Publish first, ack second.** If you ack first and crash before publishing, the result is lost forever. If you publish first and crash before acking, the task stays recoverable (worst case: duplicate, which CEO can handle).
2. **Single-slot processing.** Each queue has ONE processing key. Always: take → process → ack → take next. Never take twice without acking — the first task is silently overwritten.
