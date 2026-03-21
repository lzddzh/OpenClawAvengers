---
name: virtual-company
description: High-level task dispatch for the virtual company multi-agent team. Use when handing off work between agents (Secretary, CEO, Dev, QA, Designer). Provides typed commands for dispatching tasks, reporting results, sending bugs, approving code, checkpointing progress, and reporting failures — all with automatic validation and agent wake-ups.
metadata:
  openclaw:
    requires:
      bins: [node]
    always: true
---

# Virtual Company — Task Dispatch

Script: `~/.openclaw/skills/virtual-company/scripts/dispatch.js`

**Requires env vars:** `OPENCLAW_AGENT_ID` (your agent ID) and `OPENCLAW_QUEUE` (your queue name).

All commands auto-validate inputs, format messages correctly, and output a `wake` instruction — after running a dispatch command, call `sessions_send` with the `agentId` and `message` from the `wake` output to wake the target agent.

## Secretary Commands

```bash
# Dispatch a feature request to CEO
dispatch.js request "Add OAuth authentication" --project splitfree --path ~/my_projects/splitfree --context "React + Ionic"

# Relay user's plan approval to CEO
dispatch.js plan-response abc123 --approved --feedback "looks good"
```

## CEO Commands

```bash
# Send plan to user for approval (via Secretary)
dispatch.js plan abc123 "Dev will add OAuth, QA will review, Designer will check UX" --routing medium

# Dispatch subtask to Dev
dispatch.js subtask dev abc123 abc123-1 "Add OAuth middleware" --project splitfree --path ~/my_projects/splitfree --return-to qa

# Dispatch subtask to Designer
dispatch.js subtask designer abc123 abc123-2 "Design OAuth login page" --project splitfree

# Send progress update to user
dispatch.js progress "2/4 subtasks done. Dev working on dashboard." --remaining "~30 min"

# Report task complete to user
dispatch.js done "OAuth authentication implemented with Google and GitHub providers" --files "src/auth.ts,src/login.tsx" --issues "No Apple Sign-In yet"
```

## Dev Commands

```bash
# Hand off to QA for review (or any next agent in pipeline)
dispatch.js handoff qa abc123 abc123-1 "Implemented OAuth middleware" --files "src/auth.ts,src/login.tsx" --project splitfree --path ~/my_projects/splitfree

# Hand off to Designer for UI review
dispatch.js handoff designer abc123 abc123-2 "Built login page" --files "src/login.tsx" --project splitfree --path ~/my_projects/splitfree

# Save progress checkpoint (resumable on crash)
dispatch.js checkpoint '{"step":"wrote auth middleware","filesChanged":["src/auth.ts"]}'

# Report failure (auto-requeues, escalates after 3)
dispatch.js fail "Cannot find module passport" --step "install deps" --tried "npm install, pnpm install"
```

## QA Commands

```bash
# Code passes — route to CEO (non-UI) or Designer (UI)
dispatch.js pass abc123 abc123-1 --files "src/auth.ts" --notes "Clean implementation"
dispatch.js pass abc123 abc123-1 --files "src/login.tsx" --ui  # routes to Designer

# Code has bugs — route to Dev
dispatch.js bugs dev abc123 abc123-1 "src/auth.ts:42 — token not refreshed on expiry" "src/auth.ts:58 — missing error handler" --round 1 --files "src/auth.ts"
```

## Designer Commands

```bash
# UX approved — route to CEO
dispatch.js design-pass abc123 abc123-1 --verdict "Login flow is clean and intuitive"

# UX issues — route to Dev
dispatch.js design-fail abc123 abc123-1 "Submit button should say 'Sign In' not 'Submit'" "Missing loading state on OAuth redirect" --round 1
```

## General Commands (any agent)

```bash
# Report blocker
dispatch.js blocked "Redis container not running" --action "Run: docker start openclaw-redis"

# Ask a question (defaults to secretary, or specify --to)
dispatch.js question "Should OAuth support Apple Sign-In?" --to ceo --context "Apple requires paid developer account"

# Save checkpoint
dispatch.js checkpoint '{"step":"...","filesChanged":[...]}'

# Report failure
dispatch.js fail "error message" --step "step name" --tried "what was attempted"
```

## After Every Command

The script outputs a `wake` JSON with the target agent info. **You must call `sessions_send`** with that `agentId` and `message` to wake the target agent immediately.

## Underlying Transport

This skill wraps `~/.openclaw/skills/redis-mq/scripts/mq.js`. The Redis MQ provides:
- At-least-once delivery
- Checkpoint/resume on crash
- Error context accumulation across retries
- Auto-escalation after 3 failures
- Stale task recovery via Secretary heartbeat

See the `redis-mq` skill for low-level commands if needed.
