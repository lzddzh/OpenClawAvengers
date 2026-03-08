#!/usr/bin/env node
/**
 * mem0.js — Memory layer CLI for OpenClaw agents
 *
 * Commands:
 *   add <text> [--agent <id>] [--project <id>] [--run <id>]
 *   search <query> [--agent <id>] [--project <id>] [--limit N]
 *   get-all [--agent <id>] [--project <id>]
 *   delete <memoryId>
 *   clear [--agent <id>] [--project <id>] [--run <id>]
 *
 * Scoping:
 *   --agent    → agent-specific memory (maps to Mem0 agentId)
 *   --project  → project-level memory (maps to Mem0 userId)
 *   --run      → task-scoped memory (maps to Mem0 runId)
 *
 * Examples:
 *   # Store a personal learning
 *   mem0.js add "ionViewDidEnter fires after useEffect in Ionic" --agent ultron --project splitfree
 *
 *   # Store a project-wide fact (any agent can find it)
 *   mem0.js add "SegmentClient singleton at src/lib/segment.ts" --project splitfree
 *
 *   # Recall before starting a task
 *   mem0.js search "analytics tracking" --agent ultron --project splitfree
 *
 *   # Recall project-wide knowledge
 *   mem0.js search "segment client" --project splitfree
 */

import { Memory } from "mem0ai/oss";
import { readFileSync } from "node:fs";

// Read DeepInfra API key from openclaw.json (single source of truth)
function getDeepInfraKey() {
  try {
    const cfg = JSON.parse(readFileSync(new URL("../../../openclaw.json", import.meta.url), "utf8"));
    return cfg.models.providers.deepinfra.apiKey;
  } catch {
    return null;
  }
}

// Embeddings: local via Ollama (fast, free)
const OLLAMA_URL   = process.env.MEM0_OLLAMA_URL   || "http://localhost:11434";
const EMBED_MODEL  = process.env.MEM0_EMBED_MODEL  || "nomic-embed-text:latest";
const EMBED_DIMS   = parseInt(process.env.MEM0_EMBED_DIMS || "768");

// LLM: cloud via DeepInfra (same model the agents use)
const LLM_BASE_URL = process.env.MEM0_LLM_BASE_URL || "https://api.deepinfra.com/v1/openai";
const LLM_API_KEY  = process.env.MEM0_LLM_API_KEY  || getDeepInfraKey() || (() => { throw new Error("MEM0_LLM_API_KEY env var or openclaw.json deepinfra.apiKey required"); })();
const LLM_MODEL    = process.env.MEM0_LLM_MODEL    || "moonshotai/Kimi-K2.5";

// Vector store: Redis Stack on port 6380
const REDIS_URL    = process.env.MEM0_REDIS_URL     || "redis://localhost:6380";

const config = {
  version: "v1.1",
  embedder: {
    provider: "ollama",
    config: {
      model: EMBED_MODEL,
      url: OLLAMA_URL,
      embeddingDims: EMBED_DIMS,
    },
  },
  vectorStore: {
    provider: "redis",
    config: {
      collectionName: "mem0",
      embeddingModelDims: EMBED_DIMS,
      redisUrl: REDIS_URL,
    },
  },
  llm: {
    provider: "openai",
    config: {
      model: LLM_MODEL,
      apiKey: LLM_API_KEY,
      baseURL: LLM_BASE_URL,
    },
  },
  disableHistory: true,
};

function parseArgs(args) {
  const positional = [];
  const flags = {};
  let i = 0;
  while (i < args.length) {
    if (args[i].startsWith("--")) {
      const key = args[i].slice(2);
      const val = args[i + 1] && !args[i + 1].startsWith("--") ? args[++i] : true;
      flags[key] = val;
    } else {
      positional.push(args[i]);
    }
    i++;
  }
  return { positional, flags };
}

function buildEntity(flags) {
  const entity = {};
  if (flags.agent)   entity.agentId = flags.agent;
  if (flags.project) entity.userId  = flags.project;
  if (flags.run)     entity.runId   = flags.run;
  return entity;
}

async function main() {
  const [,, cmd, ...rest] = process.argv;

  if (!cmd) {
    console.error("Usage: mem0.js <add|search|get-all|delete|clear> [args...] [--agent <id>] [--project <id>]");
    process.exit(1);
  }

  const { positional, flags } = parseArgs(rest);

  try {
    const memory = new Memory(config);

    if (cmd === "add") {
      const text = positional.join(" ");
      if (!text) {
        console.error("Usage: mem0.js add <text> [--agent <id>] [--project <id>] [--run <id>]");
        process.exit(1);
      }
      const entity = buildEntity(flags);
      const result = await memory.add(text, entity);
      console.log(JSON.stringify({ ok: true, results: result.results }));

    } else if (cmd === "search") {
      const query = positional.join(" ");
      if (!query) {
        console.error("Usage: mem0.js search <query> [--agent <id>] [--project <id>] [--limit N]");
        process.exit(1);
      }
      const entity = buildEntity(flags);
      if (flags.limit) entity.limit = parseInt(flags.limit);
      const result = await memory.search(query, entity);
      console.log(JSON.stringify({ ok: true, results: result.results }));

    } else if (cmd === "get-all") {
      const entity = buildEntity(flags);
      if (flags.limit) entity.limit = parseInt(flags.limit);
      const result = await memory.getAll(entity);
      console.log(JSON.stringify({ ok: true, results: result.results }));

    } else if (cmd === "delete") {
      const id = positional[0];
      if (!id) {
        console.error("Usage: mem0.js delete <memoryId>");
        process.exit(1);
      }
      const result = await memory.delete(id);
      console.log(JSON.stringify({ ok: true, deleted: id, ...result }));

    } else if (cmd === "clear") {
      const entity = buildEntity(flags);
      if (!flags.agent && !flags.project && !flags.run) {
        console.error("Safety: must specify at least --agent, --project, or --run to clear");
        process.exit(1);
      }
      const result = await memory.deleteAll(entity);
      console.log(JSON.stringify({ ok: true, cleared: true, ...result }));

    } else {
      console.error(`Unknown command: ${cmd}`);
      process.exit(1);
    }
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
}

main();
