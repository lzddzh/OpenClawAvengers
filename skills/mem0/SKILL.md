---
name: mem0
description: Long-term memory layer for OpenClaw agents. Use to store knowledge during tasks (add), recall relevant knowledge before starting work (search), list all memories (get-all), or clean up (delete/clear). Agents store facts incrementally as they discover them, then recall at the start of each new task.
---

# Mem0 Memory Layer

Script: `~/.openclaw/skills/mem0/scripts/mem0.js`

Redis: `127.0.0.1:6380` (Redis Stack — same instance as MQ)

Embeddings: Ollama `nomic-embed-text` (local, 768 dims)

LLM: DeepInfra Kimi-K2.5 (fact extraction)

## Commands

```bash
# Store a memory (LLM extracts atomic facts automatically)
node ~/.openclaw/skills/mem0/scripts/mem0.js add "<text>" --agent <id> --project <id> [--run <id>]

# Recall relevant memories (semantic search)
node ~/.openclaw/skills/mem0/scripts/mem0.js search "<query>" --agent <id> --project <id> [--limit N]

# List all memories for an agent/project
node ~/.openclaw/skills/mem0/scripts/mem0.js get-all --agent <id> --project <id>

# Delete a specific memory
node ~/.openclaw/skills/mem0/scripts/mem0.js delete <memoryId>

# Clear all memories for a scope (requires at least one filter)
node ~/.openclaw/skills/mem0/scripts/mem0.js clear --agent <id> [--project <id>] [--run <id>]
```

## Scoping

| Flag | Maps to | Use for |
|---|---|---|
| `--agent <id>` | Mem0 `agentId` | Personal knowledge (how I work, past approaches, lessons) |
| `--project <id>` | Mem0 `userId` | Project-wide facts (codebase conventions, file locations) |
| `--run <id>` | Mem0 `runId` | Task-scoped memory (what happened in this specific feature) |

## Agent Workflow

**At task start — recall:**
```bash
node mem0.js search "<task description>" --agent ultron --project splitfree
node mem0.js search "<task description>" --project splitfree
```

**During work — memorize incrementally:**
```bash
node mem0.js add "SegmentClient singleton at src/lib/segment.ts" --project splitfree
node mem0.js add "ionViewDidEnter fires after useEffect in Ionic" --agent ultron --project splitfree
```

**After task — context is disposable:**
Key knowledge was already extracted to Mem0 during work. Conversation history can be discarded.

## Status: WORKING (verified 2026-03-08)

All commands functional: add (with LLM fact extraction + dedup), search (semantic), get-all, delete, clear.

API key: reads `MEM0_LLM_API_KEY` env var, falls back to `~/.openclaw/openclaw.json` deepinfra.apiKey.

### Caveats
- **No hyphens in scope names** — `--project my-app` breaks RediSearch TAG queries. Use `myapp` or `my_app`.
- **Slow adds (~20-40s)** — Kimi-K2.5 reasoning overhead. Correct but not fast.

### Patches in `node_modules/mem0ai/dist/oss/` (lost on reinstall)

Applied to both `index.js` and `index.mjs`:

1. **`tool_calls` empty array is truthy** — `if (response.tool_calls)` → `if (response.tool_calls?.length)` (4 occurrences)
2. **KNN + TAG filter on empty index** — wrapped dedup search in `addToVectorStore` with try/catch
3. **KNN hybrid query syntax** — `${filterExpr} =>` → `(${filterExpr})=>` (parenthesization required by RediSearch DIALECT 2)

See `~/.openclaw/docs/virtual-company.md` for full architecture details.
