#!/bin/bash
# OpenClaw Agent Launcher
# Starts all virtual company agents

echo "=== OpenClaw Virtual Company Agent Launcher ==="
echo ""

WORKERS_DIR="$HOME/.openclaw/workers"

cd "$WORKERS_DIR"

# Function to start an agent
start_agent() {
    local name=$1
    local dir=$2
    local script=$3
    local log=$4
    
    echo "Starting $name in $dir..."
    cd "$dir"
    nohup node "$script" > "$log" 2>&1 &
    echo $! > "$dir/.pid"
    echo "  $name started (PID: $(cat $dir/.pid))"
    cd "$WORKERS_DIR"
}

# Check if agents are already running
is_running() {
    local pidfile=$1
    if [ -f "$pidfile" ]; then
        local pid=$(cat "$pidfile" 2>/dev/null)
        if kill -0 "$pid" 2>/dev/null; then
            return 0
        fi
    fi
    return 1
}

echo "Checking current status..."

for agent in ceo dev qa designer; do
    dir="$WORKERS_DIR/$agent"
    if is_running "$dir/.pid"; then
        echo "  $agent: ALREADY RUNNING (PID: $(cat $dir/.pid))"
    fi
done

echo ""
echo "Starting agents that aren't running..."

# CEO must start first to process the backlog
if ! is_running "$WORKERS_DIR/ceo/.pid"; then
    start_agent "CEO (Steve)" "$WORKERS_DIR/ceo" "steve.js" "steve.out"
    sleep 2  # Give CEO a moment to start
fi

# Dev
if ! is_running "$WORKERS_DIR/dev/.pid"; then
    start_agent "Dev (Ultron)" "$WORKERS_DIR/dev" "ultron.js" "ultron.out"
fi

# QA
if ! is_running "$WORKERS_DIR/qa/.pid"; then
    start_agent "QA (Vision)" "$WORKERS_DIR/qa" "vision.js" "vision.out"
fi

# Designer
if ! is_running "$WORKERS_DIR/designer/.pid"; then
    start_agent "Designer (Natasha)" "$WORKERS_DIR/designer" "natasha.js" "natasha.out"
fi

echo ""
echo "=== Status ==="
for agent in ceo dev qa designer; do
    dir="$WORKERS_DIR/$agent"
    if is_running "$dir/.pid"; then
        echo "  $agent: RUNNING (PID: $(cat $dir/.pid))"
    else
        echo "  $agent: NOT RUNNING"
    fi
done

echo ""
echo "Use 'tail -f $WORKERS_DIR/ceo/steve.out' to watch CEO logs"
echo "Agents are now running in the background."
