# Local Models for OpenClaw (MLX)

## Hardware

- **Machine**: MacBook Pro (MacBookPro18,4)
- **Chip**: Apple M1 Max (10-core: 8P + 2E)
- **Memory**: 64 GB unified / 400 GB/s bandwidth
- **OS**: macOS (Darwin 24.5.0)

## Why MLX over Ollama

MLX runs natively on Apple Silicon's Metal GPU and unified memory architecture.
On this M1 Max, MLX delivers significantly better throughput than llama.cpp/Ollama
for the same model and quantization.

## Installation

All MLX tooling lives in a dedicated venv at `~/.openclaw/mlx-env/`.

```bash
# Create venv (one-time)
python3 -m venv ~/.openclaw/mlx-env

# Activate
source ~/.openclaw/mlx-env/bin/activate

# Install packages
pip install mlx-lm        # text models
pip install mlx-vlm       # vision models
```

### Installed versions (as of 2026-03-07)

| Package   | Version |
|-----------|---------|
| mlx-lm    | 0.31.0  |
| mlx-vlm   | 0.3.12  |
| mlx       | 0.31.0  |
| mlx-metal | 0.31.0  |

## Models

### GLM-4.7-Flash-4bit (text/code/reasoning) ← current

- **HuggingFace**: `mlx-community/GLM-4.7-Flash-4bit`
- **Architecture**: 30B total params, ~3B active (Mixture of Experts)
- **Quantization**: 4-bit (switched from 8-bit to prevent OOM crashes)
- **Cache size**: ~16 GB
- **Peak memory**: ~16 GB
- **Speed**: ~55–65 tokens/sec on M1 Max 64GB (estimated)
- **Context**: 128K tokens
- **Strengths**: Coding (SWE-Bench leader), reasoning (GPQA), tool use
- **Quality vs 8-bit**: Slight degradation on complex reasoning; indistinguishable for everyday tasks

### GLM-4.7-Flash-8bit (text/code/reasoning) ← archived

- **HuggingFace**: `mlx-community/GLM-4.7-Flash-8bit`
- **Quantization**: 8-bit
- **Peak memory**: ~31.8 GB
- **Reason archived**: OOM crashes when KV cache grew large (56k+ token system prompt)

### GLM-4.6V-Flash-8bit (vision/multimodal)

- **HuggingFace**: `mlx-community/GLM-4.6V-Flash-8bit`
- **Architecture**: 9B parameters
- **Quantization**: 8-bit
- **Cache size**: ~11 GB
- **Context**: 128K tokens
- **Strengths**: Visual QA, multimodal reasoning, vision-driven tool use
- **Requires**: `mlx-vlm` package (installed in same venv)

### Memory budget (both models loaded)

| Component              | RAM     |
|------------------------|---------|
| GLM-4.7-Flash-4bit     | ~16 GB  |
| GLM-4.6V-Flash-8bit    | ~11 GB  |
| OS + apps + KV cache   | ~15 GB  |
| **Total**              | **~42 GB** (well within 52 GB GPU limit) |

## Usage

### One-shot generation (testing)

```bash
source ~/.openclaw/mlx-env/bin/activate
mlx_lm.generate \
  --model mlx-community/GLM-4.7-Flash-8bit \
  --prompt "Your prompt here" \
  --max-tokens 300 \
  --verbose True
```

### Persistent server (OpenAI-compatible API)

```bash
source ~/.openclaw/mlx-env/bin/activate
mlx_lm.server \
  --model mlx-community/GLM-4.7-Flash-8bit \
  --port 8321
```

This exposes an OpenAI-compatible API at `http://localhost:8321/v1`.

### GPU wired memory limit

macOS limits how much unified memory the GPU can wire. By default this is too
low for large models. We raise it to 52 GB (of 64 GB) so MLX can fully load
model weights without swapping.

```bash
# Apply immediately (does not survive reboot)
sudo sysctl iogpu.wired_limit_mb=53248

# Verify
sysctl iogpu.wired_limit_mb
```

A LaunchDaemon at `/Library/LaunchDaemons/ai.openclaw.gpu-memory.plist` runs
this automatically at boot (before the MLX server starts).

### launchd service (auto-start on boot)

The MLX server runs as a macOS launchd service so it survives reboots.

- **Plist**: `~/Library/LaunchAgents/ai.openclaw.mlx-server.plist`
- **Logs**: `~/.openclaw/logs/mlx-server.log` / `mlx-server.err.log`
- **Port**: 8321

```bash
# Check service status
launchctl print gui/$(id -u)/ai.openclaw.mlx-server

# Stop the service
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-server.plist

# Start the service
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-server.plist

# View logs
tail -f ~/.openclaw/logs/mlx-server.err.log
```

### Vision model server (OpenAI-compatible API)

```bash
source ~/.openclaw/mlx-env/bin/activate
mlx_vlm.server \
  --port 8322
```

This exposes an OpenAI-compatible API at `http://localhost:8322/v1`.

Unlike the text model server, the VLM server loads models **on-demand** — specify
the model in each request's `model` field (e.g. `mlx-community/GLM-4.6V-Flash-8bit`).
The model is cached after the first request.

Endpoints: `/chat/completions`, `/responses`, `/models`, `/health`, `/unload`.

### VLM launchd service (auto-start on boot)

- **Plist**: `~/Library/LaunchAgents/ai.openclaw.mlx-vlm-server.plist`
- **Logs**: `~/.openclaw/logs/mlx-vlm-server.log` / `mlx-vlm-server.err.log`
- **Port**: 8322

```bash
# Check service status
launchctl print gui/$(id -u)/ai.openclaw.mlx-vlm-server

# Stop the service
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-vlm-server.plist

# Start the service
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-vlm-server.plist

# View logs
tail -f ~/.openclaw/logs/mlx-vlm-server.err.log
```

### OpenClaw integration

Local models are configured in `~/.openclaw/openclaw.json` using custom providers
under the `models.providers` key. Each provider points to a local server URL.

```jsonc
{
  "models": {
    "mode": "merge",            // keep built-in providers as fallbacks
    "providers": {
      "mlx-local": {
        "baseUrl": "http://localhost:8321/v1",
        "apiKey": "sk-local",   // dummy key (server has no auth)
        "api": "openai-completions",
        "models": [{
          "id": "mlx-community/GLM-4.7-Flash-8bit",
          "name": "GLM-4.7 Flash 8-bit (text/code)",
          "input": ["text"],
          "contextWindow": 128000,
          "maxTokens": 8192,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        }]
      },
      "mlx-vlm": {
        "baseUrl": "http://localhost:8322",
        "apiKey": "sk-local",
        "api": "openai-completions",
        "models": [{
          "id": "mlx-community/GLM-4.6V-Flash-8bit",
          "name": "GLM-4.6V Flash 8-bit (vision)",
          "input": ["text", "image"],
          "contextWindow": 128000,
          "maxTokens": 8192,
          "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 }
        }]
      }
    }
  },
  "agents": {
    "defaults": {
      "model":      { "primary": "mlx-local/mlx-community/GLM-4.7-Flash-8bit" },
      "imageModel": { "primary": "mlx-vlm/mlx-community/GLM-4.6V-Flash-8bit" }
    }
  }
}
```

Model IDs must match what the server returns via `/v1/models` (or `/models` for VLM).

Useful CLI commands:

```bash
# Check configured models
openclaw models status

# Change default model
openclaw models set <provider/model-id>

# Set image/vision model
openclaw models set-image <provider/model-id>

# List all available models
openclaw models list --all
```

### Port summary

| Service              | Port  | Protocol |
|----------------------|-------|----------|
| OpenClaw Gateway     | 18789 | WebSocket |
| MLX Text Server      | 8321  | HTTP (OpenAI-compatible) |
| MLX VLM Server       | 8322  | HTTP (OpenAI-compatible) |

## Model cache

Models are cached by HuggingFace at `~/.cache/huggingface/hub/`.

```bash
# List cached models
ls ~/.cache/huggingface/hub/

# Check size of a model
du -sh ~/.cache/huggingface/hub/models--mlx-community--GLM-4.7-Flash-8bit

# Remove a model (irreversible — will need re-download)
rm -rf ~/.cache/huggingface/hub/models--mlx-community--MODEL-NAME
```

## Memory tips

- The 52 GB GPU wired limit is a **ceiling**, not a reservation. The GPU only
  wires what models actually need (~43 GB with both loaded).
- Docker Desktop runs a Linux VM that uses ~6 GB by default. Reduce it in
  Docker Desktop → Settings → Resources (4 GB / 4 CPUs is plenty for typical
  containers).
- If memory is tight, stop the VLM server or unload its model via
  `curl -X POST http://localhost:8322/unload` — it reloads on next request.

## Desktop Automation

Jarvis can control the mouse, keyboard, and screen via two tools:

### cliclick (mouse & keyboard)

Installed at `/opt/homebrew/bin/cliclick`. Requires **Accessibility** permission for Terminal in System Settings → Privacy & Security → Accessibility.

```bash
cliclick c:500,300       # left click at x,y
cliclick t:"hello"       # type text
cliclick kp:cmd-c        # key combo
cliclick p:.             # print current mouse position
```

### screencapture (screenshots)

Built-in at `/usr/sbin/screencapture` — always use full path (not in default PATH).

```bash
/usr/sbin/screencapture /tmp/screen.png        # full screen
/usr/sbin/screencapture -R 0,0,1920,1080 /tmp/screen.png  # region
```

Requires **Screen Recording** permission for Terminal in System Settings → Privacy & Security → Screen Recording.

### Workflow: visual click

```bash
/usr/sbin/screencapture /tmp/screen.png   # take screenshot
# send to VLM to identify coordinates
cliclick c:x,y                            # click identified position
```

**Prefer `open -a "AppName"` over clicking icons** — faster and more reliable.

## Troubleshooting

- **`ModuleNotFoundError: No module named 'mlx_lm'`**: You need to activate the venv first: `source ~/.openclaw/mlx-env/bin/activate`
- **`externally-managed-environment` error from pip**: Don't install into system Python. Use the venv.
- **Slow generation**: Make sure you're using MLX (not CPU fallback). Check that `mlx-metal` is installed.
- **Out of memory**: Now using 4-bit model (~16GB). If still tight, stop VLM server: `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-vlm-server.plist`
- **KV cache bloated / Jarvis unresponsive**: Restart MLX server to clear cache: `launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-server.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/ai.openclaw.mlx-server.plist`
- **Browser loop / runaway agent**: Kill browser with `pkill -f "chrome.*openclaw"` then restart MLX server
- **Session history too large**: Archive session file — `mv ~/.openclaw/agents/main/sessions/<id>.jsonl ~/.openclaw/agents/main/sessions/<id>.jsonl.deleted.$(date +%Y-%m-%dT%H-%M-%S)`
