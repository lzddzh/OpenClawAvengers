#!/bin/bash
# Stop all OpenClaw agents

echo "=== Stopping OpenClaw Agents ==="
echo ""

WORKERS_DIR="$HOME/.openclaw/workers"

for agent in ceo dev qa designer; do
    dir="$WORKERS_DIR/$agent"
    pidfile="$dir/.pid"
    
    if [ -f "$pidfile" ]; then
        pid=$(cat "$pidfile" 2>/dev/null)
        if kill -0 "$pid" 2>/dev/null; then
            echo "Stopping $agent (PID: $pid)..."
            kill "$pid" 2>/dev/null
            sleep 1
            rm -f "$pidfile"
            echo "  $agent stopped"
        else
            echo "  $agent: already dead, cleaning up"
            rm -f "$pidfile"
        fi
    else
        echo "  $agent: not running (no pidfile)"
    fi
done

echo ""
echo "Done."
