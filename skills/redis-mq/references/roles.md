# Virtual Company Roles & Handoff Flow

## Agents & Queues

| Agent | OpenClaw ID | Queue | Telegram Bot | Responsibility |
|---|---|---|---|---|
| Secretary | main | `secretary` | default bot | Relay between user and CEO. Only user-facing agent. |
| CEO | steve | `ceo` | steve bot | Plans, dispatches, monitors, adapts, releases. |
| Developer | ultron | `dev` | ultron bot | Writes code. Implements subtasks. |
| QA | vision | `qa` | vision bot | Code review. Routes passes/failures directly. |
| Designer | natasha | `designer` | natasha bot | UX design + review. Routes passes/failures directly. |

## Flow: Decentralized routing with CEO oversight

```
User → Secretary → [ceo] CEO plans & breaks down
                           │
                           ├─▶ [dev] subtask 1         ← dispatched now
                           ├─▶ [designer] subtask 2     ← dispatched now (parallel!)
                           │
                           │   Decentralized review loops:
                           │   Dev → QA → (pass) → Designer → (pass) → CEO
                           │   Dev → QA → (fail) → Dev → QA (up to 2 rounds)
                           │   Dev → QA → Designer → (fail) → Dev → QA → Designer (up to 2 rounds)
                           │
                           │   Round 3+ escalates to CEO
                           │
                           └─▶ all done → [secretary] → User ✓
```

**Routing rules:**
- CEO dispatches initial subtasks to `dev` (with `returnTo: qa` for small/medium, `returnTo: ceo` for trivial)
- QA routes passes to `designer` (UI) or `ceo` (non-UI)
- QA routes bugs directly to `dev` (rounds 1-2), escalates to `ceo` (round 3+)
- Designer routes passes to `ceo`, failures to `dev` (rounds 1-2), escalates (round 3+)
- Dev always routes completed work to `returnTo` queue

## Dispatch Skill

Agents use `~/.openclaw/skills/virtual-company/scripts/dispatch.js` for typed, validated commands instead of raw `mq.js`. See the `virtual-company` skill SKILL.md for all available commands.

## Key Fields

- **`parentTaskId`** — links subtask to parent feature
- **`subtaskId`** — unique subtask ID within a plan
- **`returnTo`** — where Dev sends completed work (`qa` for normal tasks, `ceo` for trivial)
- **`type`** — `feature`, `dev-result`, `qa-review`, `qa-escalation`, `design-spec`, `design-review`, `design-escalation`, `question`, `plan-approval`, `plan-response`

## Critical Ordering Rules

1. **Publish first, ack second.** Crash between = recoverable duplicate. Ack first + crash = lost forever.
2. **Single-slot processing.** Always: take → process → ack → take next.
3. **Wake after publish.** Call `sessions_send` with `sessionKey: "agent:<agentId>:main"` after every publish.
