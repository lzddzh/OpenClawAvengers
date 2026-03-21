# OpenClaw — Channels

Channels are the external communication layer connecting agents to users via messaging platforms.

## Supported Platforms (30+)

WhatsApp (Baileys), Telegram (gramm), Discord (discord.js), Slack, Signal, iMessage/BlueBubbles, Google Chat, IRC, Microsoft Teams, Matrix, Feishu, LINE, Mattermost, Nextcloud Talk, Nostr, Synology Chat, Tlon, Twitch, Zalo, WebChat, and more.

## Configuration

In `openclaw.json` under `channels.<provider>`:

```json5
{
  "channels": {
    "telegram": {
      "enabled": true,
      "dmPolicy": "allowlist",        // "pairing" | "allowlist" | "open" | "disabled"
      "allowFrom": ["5835887041"],     // user IDs or ["*"]
      "groupPolicy": "allowlist",
      "streaming": "partial",          // partial message edits while generating
      "accounts": {
        "default": {
          "botToken": "...",
          "dmPolicy": "pairing",
          "groupPolicy": "allowlist",
          "streaming": "partial"
        }
      }
    }
  }
}
```

## DM Policies

| Policy | Behavior |
|--------|----------|
| `pairing` | Unknown senders get a one-time pairing code; bot ignores until approved |
| `allowlist` | Only IDs in `allowFrom` can DM |
| `open` | Anyone can DM |
| `disabled` | No DMs accepted |

## Bindings (Multi-Agent Routing)

Route inbound messages to agents by `(channel, accountId, peer)`:

```json5
{
  "bindings": [
    {
      "agentId": "ultron",
      "match": { "channel": "telegram", "accountId": "ultron" }
    }
  ]
}
```

**Specificity hierarchy:**
1. Peer match (exact DM/group/channel ID)
2. ParentPeer match (thread inheritance)
3. Guild ID + roles (Discord)
4. Account ID
5. Channel-level fallback
6. Default agent

## Platform-Specific Notes

### Telegram
- Bot token from BotFather
- Long polling (default) or webhook mode
- Streaming via partial message edits
- Forum supergroup topic isolation
- Voice note support

### WhatsApp
- WhatsApp Web bridge (Baileys)
- QR code pairing
- Most complex to configure (Meta API requirements)

### Discord
- Application + bot setup
- Threads, reactions, permissions
- Good for team use

## Docs
- https://docs.openclaw.ai/channels/telegram
