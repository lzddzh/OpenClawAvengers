# OpenClaw — Plugins

Plugins are TypeScript modules loaded at runtime via `jiti`. They extend OpenClaw's capabilities at a deeper level than skills.

## Two Plugin Models

1. **Native OpenClaw plugins** (`openclaw.plugin.json` manifest + runtime module)
2. **Compatible bundles** (Codex-style, Claude-style, Cursor-style layouts)

## Four Categories

| Category | Purpose | Examples |
|----------|---------|---------|
| Channel | Add messaging platforms | Telegram, WhatsApp, Discord |
| Tool | Extend capabilities | Spotify, Jira, Home Assistant |
| Memory | Replace storage engines | Pinecone, Weaviate, Mem0 |
| Provider | Change LLM backends | Custom model providers |

## Plugin Manifest (`openclaw.plugin.json`)

Exports: `id`, `name`, `configSchema` (JSON Schema), `register(api)` function, `kind`.

## Registration Methods (via `register(api)`)

- `registerTool` — add tools
- `registerHook` — lifecycle hooks
- `on(...)` — typed lifecycle events
- `registerChannel` — messaging platforms
- `registerProvider` — LLM backends
- `registerSpeechProvider` — TTS/STT
- `registerMediaUnderstandingProvider` — vision/audio understanding
- `registerWebSearchProvider` — web search
- `registerHttpRoute` — HTTP endpoints
- `registerCommand` — CLI commands
- `registerCli` — CLI subcommands
- `registerContextEngine` — context injection
- `registerService` — background services

## Hooks vs Slots

- **Hooks** are additive — multiple plugins can listen to `onMessage`
- **Slots** are exclusive — only one `contextEngine` or `memory` plugin at a time

## Discovery Precedence

1. Config-specified paths (`plugins.load.paths`)
2. Workspace extensions (`.openclaw/extensions/`)
3. Global extensions (`~/.openclaw/extensions/`)
4. Bundled extensions

## Configuration

```json5
{
  "plugins": {
    "slots": { "memory": "openclaw-mem0" },
    "entries": {
      "openclaw-mem0": {
        "enabled": true,
        "config": { ... }
      },
      "memory-core": { "enabled": false }
    }
  }
}
```

## Docs
- https://docs.openclaw.ai/tools/plugin
