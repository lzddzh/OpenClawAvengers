# OpenClaw — Skills

Skills are the extension system — Markdown files with YAML frontmatter that define how an agent performs specific tasks.

## Loading Precedence (highest to lowest)

1. **Workspace skills**: `<workspace>/skills`
2. **Managed/local skills**: `~/.openclaw/skills`
3. **Bundled skills**: shipped with installation
4. Extra dirs via `skills.load.extraDirs`
5. Plugin-provided skills

## SKILL.md Format

```yaml
---
name: skill-identifier
description: what the skill does
homepage: https://...
user-invocable: true/false
disable-model-invocation: true/false
command-dispatch: tool
metadata:
  openclaw:
    requires:
      bins: [binary-name]
      env: [VAR_NAME]
      config: [config.path]
    os: [darwin, linux]
    always: true
---

Instructions for the agent on how to use this skill...
```

## Gating

Skills filter at load time based on:
- Required binaries on PATH
- Environment variables
- Config values
- OS platform

## Configuration

```json5
{
  "skills": {
    "install": { "nodeManager": "pnpm" },
    "entries": {
      "skill-name": {
        "enabled": true,
        "apiKey": { "source": "...", "provider": "...", "id": "..." },
        "env": { "VAR": "value" },
        "config": { "customKey": "value" }
      }
    }
  }
}
```

## ClawHub Registry

Public registry at https://clawhub.com with 5,400+ skills.

```bash
clawhub install <slug>
clawhub update --all
```

## Token Cost

~24 tokens per skill (base 195 chars + ~97 chars per skill).
