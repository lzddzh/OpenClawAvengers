#!/usr/bin/env bash
# reset-agents.sh — Clean slate for all virtual company agents
#
# Clears:
#   - Redis MQ queues (all)
#   - Mem0 memory (Redis vector keys)
#   - Agent session history (.jsonl files)
#   - Backup sessions
#   - Steve's plans (active + done)
#   - Agent workspace memory folders
#   - Main workspace memory files
#
# Does NOT touch:
#   - SOUL.md, HEARTBEAT.md, TOOLS.md, IDENTITY.md, USER.md, AGENTS.md, BOOTSTRAP.md
#   - openclaw.json config
#   - Redis infrastructure (memory_migrations key, etc.)

set -euo pipefail

OPENCLAW="$HOME/.openclaw"
MQ="node $OPENCLAW/skills/redis-mq/scripts/mq.js"
RED='\033[0;31m'
GRN='\033[0;32m'
YLW='\033[1;33m'
NC='\033[0m'

ok()   { echo -e "${GRN}✓${NC} $1"; }
info() { echo -e "${YLW}→${NC} $1"; }
err()  { echo -e "${RED}✗${NC} $1"; }

echo ""
echo "🧹 OpenClaw agent reset"
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# ── 1. Redis MQ — clear all queues ────────────────────────────────────────────
info "Clearing Redis MQ queues..."
queues=$(node -e "
const net = require('net');
const client = net.createConnection(6380, '127.0.0.1');
let buf = '';
client.on('data', d => {
  buf += d;
  // wait for full response
  setTimeout(() => {
    const lines = buf.split('\r\n');
    const names = [];
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('\$') && lines[i+1]) names.push(lines[i+1]);
    }
    // strip prefix and processing: keys
    names.filter(k => k.startsWith('openclaw:mq:') && !k.includes(':processing:'))
         .map(k => k.replace('openclaw:mq:', ''))
         .forEach(q => console.log(q));
    client.destroy();
  }, 200);
});
client.write('*2\r\n\$4\r\nKEYS\r\n\$13\r\nopenclaw:mq:*\r\n');
" 2>/dev/null)

if [ -z "$queues" ]; then
  ok "MQ queues already empty"
else
  while IFS= read -r q; do
    $MQ clear "$q" > /dev/null 2>&1 && ok "Cleared queue: $q" || err "Failed to clear queue: $q"
  done <<< "$queues"
fi

# Also clear any stale processing keys
docker exec openclaw-redis redis-cli -p 6379 KEYS 'openclaw:mq:processing:*' 2>/dev/null \
  | xargs -r docker exec openclaw-redis redis-cli -p 6379 DEL > /dev/null 2>&1
ok "Cleared processing keys"

# ── 2. Mem0 — clear all vector memories ───────────────────────────────────────
info "Clearing Mem0 memories..."
mem0_count=$(docker exec openclaw-redis redis-cli -p 6379 KEYS 'mem0:mem0:*' 2>/dev/null | wc -l | tr -d ' ')
if [ "$mem0_count" -gt 0 ]; then
  docker exec openclaw-redis redis-cli -p 6379 KEYS 'mem0:mem0:*' 2>/dev/null \
    | xargs docker exec openclaw-redis redis-cli -p 6379 DEL > /dev/null 2>&1
  ok "Deleted $mem0_count Mem0 entries"
else
  ok "Mem0 already empty"
fi

# ── 3. Session history — all agents ───────────────────────────────────────────
info "Clearing agent session history..."
session_count=0
for agent_dir in "$OPENCLAW/agents"/*/sessions; do
  if [ -d "$agent_dir" ]; then
    count=$(find "$agent_dir" -name "*.jsonl" 2>/dev/null | wc -l | tr -d ' ')
    if [ "$count" -gt 0 ]; then
      rm -f "$agent_dir"/*.jsonl
      session_count=$((session_count + count))
    fi
  fi
done
ok "Deleted $session_count session files"

# ── 4. Backup sessions ─────────────────────────────────────────────────────────
info "Clearing backup sessions..."
if [ -d "$OPENCLAW/backup" ] && [ "$(ls -A "$OPENCLAW/backup" 2>/dev/null)" ]; then
  backup_count=$(find "$OPENCLAW/backup" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')
  rm -rf "$OPENCLAW/backup"/*/
  ok "Deleted $backup_count backup folder(s)"
else
  ok "No backups to clear"
fi

# ── 5. Steve's plans ──────────────────────────────────────────────────────────
info "Clearing Steve's plans..."
plans_dir="$OPENCLAW/agents/steve/workspace/plans"
if [ -d "$plans_dir" ]; then
  plan_count=$(find "$plans_dir" -name "*.json" 2>/dev/null | wc -l | tr -d ' ')
  find "$plans_dir" -name "*.json" -delete 2>/dev/null
  # Clear done/ subfolder contents too
  if [ -d "$plans_dir/done" ]; then
    done_count=$(find "$plans_dir/done" -name "*.json" 2>/dev/null | wc -l | tr -d ' ')
    find "$plans_dir/done" -name "*.json" -delete 2>/dev/null
    plan_count=$((plan_count + done_count))
  fi
  ok "Deleted $plan_count plan file(s)"
else
  ok "No plans directory found"
fi

# ── 6. Agent workspace memory folders ─────────────────────────────────────────
info "Clearing agent workspace memory..."
mem_count=0
for mem_dir in "$OPENCLAW/agents"/*/workspace/memory; do
  if [ -d "$mem_dir" ]; then
    count=$(find "$mem_dir" -type f 2>/dev/null | wc -l | tr -d ' ')
    if [ "$count" -gt 0 ]; then
      rm -f "$mem_dir"/*
      mem_count=$((mem_count + count))
    fi
  fi
done
ok "Deleted $mem_count workspace memory file(s)"

# ── 7. Main workspace memory ───────────────────────────────────────────────────
info "Clearing main workspace memory..."
main_mem="$OPENCLAW/workspace/memory"
if [ -d "$main_mem" ] && [ "$(ls -A "$main_mem" 2>/dev/null)" ]; then
  count=$(find "$main_mem" -type f | wc -l | tr -d ' ')
  rm -f "$main_mem"/*
  ok "Deleted $count main workspace memory file(s)"
else
  ok "Main workspace memory already empty"
fi

echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo -e "${GRN}✓ Reset complete. All agents start fresh.${NC}"
echo ""
