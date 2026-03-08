# tmp.session-learnings.md — OpenClaw Experience Notes (2026-03-07)

These are operational learnings from the first full local model session.
Not critical reference — more like "things we learned the hard way".

## KV Cache behavior

- KV cache is model-specific and non-transferable between models
- Cache size grows with each sequence (conversation turn + tool call)
- 10 cached sequences = ~18–25 GB (bad — caused unresponsiveness)
- Healthy state: 2–5 sequences, 3–10 GB
- Cache clears on MLX server restart
- Warm-up cost: 4-bit model takes ~2 min for 15k tokens, ~4 min for 35k tokens

## Token counts observed

| Scenario | Tokens |
|---|---|
| Initial system prompt (8-bit era, old session history) | 56,693 |
| After clearing session history (4-bit, fresh) | 15,085 |
| After screencapture loop accumulated | 34,530–48,384 |
| Compaction attempt (full conversation tonight) | 249,232 (exceeded 128K limit) |
| Healthy follow-up requests | 63–1,656 |

## Crashes and causes

1. **First OOM crash (03:25)**: 8-bit model + VLM both loaded, KV cache hit ceiling at 56,691 tokens. Fixed by stopping VLM server and switching to 4-bit.
2. **Compaction OOM**: OpenClaw tried to compact 249k tokens (> 128K context window). Triggered because we cleared the session after.
3. **Unresponsive / typing TTL (05:04)**: KV cache at 10 seq / 18 GB from screencapture loop. Fixed by restarting MLX server.

## Browser/agent loops

- Happened twice: both times Jarvis tried to do visual desktop automation
- Each failed tool call adds a sequence to KV cache
- Loop = exponential cache growth + no responses
- Fix: `pkill -f "chrome.*openclaw"` + restart MLX server
- SOUL.md guardrails added: confirm before browser, stop after 2 failures

## screencapture PATH issue

- `screencapture` lives at `/usr/sbin/screencapture`
- `/usr/sbin` is NOT in Jarvis's default shell PATH
- Always use full path: `/usr/sbin/screencapture`
- Took 3 failed attempts to discover this

## Session file location

- Active session: `~/.openclaw/agents/main/sessions/<uuid>.jsonl`
- Archive (not delete) to clear history:
  ```bash
  mv ~/.openclaw/agents/main/sessions/<id>.jsonl \
     ~/.openclaw/agents/main/sessions/<id>.jsonl.deleted.$(date +%Y-%m-%dT%H-%M-%S)
  ```

## Model quality comparison (rough)

- GLM-4.7-Flash-4bit ≈ Claude Sonnet 3.5–3.7 for everyday tasks
- Drops toward Haiku 3.5 for complex multi-step reasoning
- 4-bit vs 8-bit quality loss: ~3–5%, barely noticeable in practice

## Warm-up: why it's slow

- First request must build KV cache for entire system prompt
- System prompt = OpenClaw instructions + workspace files + memory
- Cloud models don't have this — always warm, but charge per token (including 15k system prompt every message)
- Local advantage: pay warm-up once per boot, all follow-ups free

## Miscellaneous

- OpenClaw cron system exists (`openclaw cron`) — Jarvis can schedule recurring tasks
- Multiple agents supported — each needs its own Telegram bot token
- Model switching mid-session not supported — model is bound at session start
- `ai.openclaw.mac` plist = macOS menu bar app (cannot easily restart via launchctl)
- Gateway restart safe — does not wipe MLX KV cache
- MLX server restart = KV cache wiped = warm-up required
