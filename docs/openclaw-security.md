# OpenClaw — Security & Companion Apps

## Security (5 Layers)

1. **Network**: Loopback binding by default, SSH/Tailscale for remote
2. **Device Identity**: Cryptographic challenge-response pairing
3. **Channel Access Control**: DM pairing codes, allowlists per channel
4. **Docker Sandboxing**: Untrusted sessions run in ephemeral containers
5. **Memory Safeguards**: Secret detection/redaction, claim verification

## Canvas (A2UI)

Agents can generate interactive HTML with special attributes:

```html
<button a2ui-action="approve">Approve</button>
```

Rendered on client devices, enabling interactive dashboards and controls.

## Companion Apps

### macOS
- Menu bar control
- Voice Wake
- WebChat interface

### iOS Node
- Device pairing
- Canvas rendering
- Camera, screen recording
- Voice input/output

### Android Node
- Connect/Chat/Voice tabs
- Canvas rendering
- Device commands

## Command Queue (Internal)

Session-aware lane-based FIFO queue — pure TypeScript, no external deps.

**Lanes:** `session:<key>`, `main` (concurrency 4), `subagent` (concurrency 8), `cron`

**Five queue modes:**
| Mode | Behavior |
|------|----------|
| `collect` | Coalesce messages (default) |
| `steer` | Inject into current run |
| `followup` | Queue after current run |
| `steer-backlog` | Steer + backlog |
| `interrupt` | Legacy interrupt mode |

Config: `debounceMs: 1000`, `cap: 20`, `drop: "summarize"`
