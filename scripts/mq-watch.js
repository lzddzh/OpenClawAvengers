#!/usr/bin/env node
/**
 * mq-watch.js — Read-only MQ monitor for OpenClaw agents
 *
 * SAFE: Uses only Redis read commands (KEYS, LLEN, LRANGE, GET).
 *       Never modifies the queue (no RPOP, BLPOP, DEL, SET, LPUSH).
 *
 * Usage:
 *   node mq-watch.js              # single snapshot
 *   node mq-watch.js --watch      # refresh every 5s
 *   node mq-watch.js --watch 10   # refresh every 10s
 *   node mq-watch.js --full       # show full task payloads
 *   node mq-watch.js --agent ceo  # filter to one agent
 */

const net = require('net');

const REDIS_HOST   = process.env.MQ_REDIS_HOST || '127.0.0.1';
const REDIS_PORT   = parseInt(process.env.MQ_REDIS_PORT || '6380');
const QUEUE_PREFIX = 'openclaw:mq:';
const PROC_PREFIX  = 'openclaw:mq:processing:';
const STALE_MS     = 15 * 60 * 1000; // 15 min (matches mq.js)

// ── ANSI colours ─────────────────────────────────────────────────────────────
const C = {
  reset:  '\x1b[0m',
  bold:   '\x1b[1m',
  dim:    '\x1b[2m',
  green:  '\x1b[32m',
  yellow: '\x1b[33m',
  red:    '\x1b[31m',
  cyan:   '\x1b[36m',
  blue:   '\x1b[34m',
  magenta:'\x1b[35m',
  white:  '\x1b[37m',
};
const isTTY = process.stdout.isTTY;
const c = isTTY ? C : Object.fromEntries(Object.keys(C).map(k => [k, '']));

// ── Minimal RESP client (read-only, one command per connection) ───────────────
function redisCmd(cmd) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(REDIS_PORT, REDIS_HOST);
    client.setEncoding('utf8');
    let buffer = '';

    client.setTimeout(10000);
    client.on('timeout', () => { client.destroy(); reject(new Error('Redis timeout')); });
    client.on('error', reject);
    client.on('data', chunk => {
      buffer += chunk;
      const parsed = parseResp(buffer);
      if (parsed.done) {
        client.destroy();
        if (parsed.err) reject(parsed.err);
        else resolve(parsed.val);
      }
    });

    const req = `*${cmd.length}\r\n` +
      cmd.map(p => { const s = String(p); return `$${Buffer.byteLength(s)}\r\n${s}`; }).join('\r\n') +
      '\r\n';
    client.write(req);
  });
}

function parseResp(buf) {
  let pos = 0;
  function line() {
    const i = buf.indexOf('\r\n', pos);
    if (i === -1) return null;
    const s = buf.slice(pos, i); pos = i + 2; return s;
  }
  function parse() {
    if (pos >= buf.length) return undefined;
    const t = buf[pos];
    if (t === '+' || t === '-' || t === ':') {
      const l = line(); if (l === null) return undefined;
      const v = l.slice(1);
      if (t === '-') throw new Error(v);
      return t === ':' ? parseInt(v) : v;
    }
    if (t === '$') {
      const l = line(); if (l === null) return undefined;
      const n = parseInt(l.slice(1));
      if (n === -1) return null;
      if (pos + n + 2 > buf.length) return undefined;
      const v = buf.slice(pos, pos + n); pos += n + 2; return v;
    }
    if (t === '*') {
      const l = line(); if (l === null) return undefined;
      const n = parseInt(l.slice(1));
      if (n === -1) return null;
      const arr = [];
      for (let i = 0; i < n; i++) { const v = parse(); if (v === undefined) return undefined; arr.push(v); }
      return arr;
    }
    return undefined;
  }
  try {
    const val = parse();
    return val === undefined ? { done: false } : { done: true, val };
  } catch (err) {
    return { done: true, err };
  }
}

// ── Read-only data fetchers ───────────────────────────────────────────────────
async function fetchSnapshot(agentFilter) {
  const allKeys = await redisCmd(['KEYS', QUEUE_PREFIX + '*']) || [];

  const queueKeys    = allKeys.filter(k => !k.includes(':processing:'));
  const processingKeys = allKeys.filter(k => k.includes(':processing:'));

  const queues     = {};
  const processing = {};
  const stale      = [];

  // Queue depths (LLEN — read only)
  for (const key of queueKeys) {
    const name = key.replace(QUEUE_PREFIX, '');
    if (agentFilter && name !== agentFilter) continue;
    queues[name] = await redisCmd(['LLEN', key]);
  }

  // Processing state (GET — read only)
  for (const key of processingKeys) {
    const agent = key.replace(PROC_PREFIX, '');
    if (agentFilter && agent !== agentFilter) continue;
    const val = await redisCmd(['GET', key]);
    if (!val) continue;
    const task = JSON.parse(val);
    const elapsed = Date.now() - new Date(task._processingStarted).getTime();
    processing[agent] = { task, elapsed };
    if (elapsed > STALE_MS) stale.push(agent);
  }

  return { queues, processing, stale };
}

// Preview up to N queued tasks (LRANGE — read only, index from tail = oldest)
async function fetchQueueItems(queue, count = 3) {
  // LRANGE -count -1 returns the last `count` items (oldest tasks, FIFO tail)
  const items = await redisCmd(['LRANGE', QUEUE_PREFIX + queue, -count, -1]) || [];
  return items.map(i => JSON.parse(i));
}

// ── Formatting helpers ────────────────────────────────────────────────────────
function elapsed(ms) {
  if (ms < 60000)  return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  return `${Math.round(ms / 3600000)}h`;
}

function ago(iso) {
  return elapsed(Date.now() - new Date(iso).getTime()) + ' ago';
}

function taskSummary(task, full) {
  const sys = ['_id','_ts','_from','_retries','_errors','_progress','_processingStarted','_escalated','_escalationReason','_recoveredAt'];
  const payload = Object.fromEntries(Object.entries(task).filter(([k]) => !sys.includes(k)));
  if (full) return JSON.stringify(payload, null, 2).split('\n').map(l => '    ' + l).join('\n');
  const short = task.task || task.type || Object.values(payload)[0] || '(no description)';
  return typeof short === 'string' ? short.slice(0, 80) : JSON.stringify(short).slice(0, 80);
}

// ── Render ────────────────────────────────────────────────────────────────────
async function render(opts) {
  const { full, agentFilter } = opts;
  const { queues, processing, stale } = await fetchSnapshot(agentFilter);

  const lines = [];
  const ts = new Date().toLocaleTimeString();

  lines.push(`${c.bold}${c.cyan}══ OpenClaw MQ Status${c.reset}  ${c.dim}${ts}${c.reset}`);
  lines.push('');

  // ── In-flight ─────────────────────────────────────────────────────────────
  const procAgents = Object.keys(processing);
  if (procAgents.length === 0) {
    lines.push(`${c.dim}  No tasks currently in-flight.${c.reset}`);
  } else {
    lines.push(`${c.bold}In-flight${c.reset}`);
    for (const agent of procAgents) {
      const { task, elapsed: ms } = processing[agent];
      const isStale = stale.includes(agent);
      const elStr   = elapsed(ms);
      const staleTag = isStale ? ` ${c.red}[STALE]${c.reset}` : '';
      const retries  = task._retries > 0 ? ` ${c.yellow}retries:${task._retries}${c.reset}` : '';
      const progress = task._progress ? ` ${c.green}✓ checkpoint${c.reset}` : '';
      const agentCol = isStale ? c.red : c.green;

      lines.push(`  ${agentCol}${c.bold}${agent.padEnd(12)}${c.reset} ${c.dim}${elStr}${c.reset}${staleTag}${retries}${progress}`);
      lines.push(`    ${c.dim}id:${c.reset} ${task._id}  ${c.dim}from:${c.reset} ${task._from}  ${c.dim}sent:${c.reset} ${ago(task._processingStarted)}`);

      if (task._progress) {
        const prog = typeof task._progress === 'string' ? task._progress : JSON.stringify(task._progress);
        lines.push(`    ${c.green}progress:${c.reset} ${prog.slice(0, 100)}`);
      }

      lines.push(`    ${c.cyan}task:${c.reset} ${taskSummary(task, full)}`);

      if (task._errors?.length) {
        lines.push(`    ${c.red}errors (${task._errors.length}):${c.reset}`);
        for (const e of task._errors.slice(-2)) {
          const msg = typeof e.error === 'string' ? e.error : JSON.stringify(e.error);
          lines.push(`      ${c.dim}#${e.attempt}${c.reset} ${msg.slice(0, 80)}`);
        }
      }
      lines.push('');
    }
  }

  // ── Queues ─────────────────────────────────────────────────────────────────
  const allAgents = [...new Set([...Object.keys(queues), ...procAgents])].sort();

  lines.push(`${c.bold}Queues${c.reset}`);
  if (allAgents.length === 0) {
    lines.push(`  ${c.dim}No queues found.${c.reset}`);
  } else {
    for (const agent of allAgents) {
      const depth  = queues[agent] ?? 0;
      const active = processing[agent] ? ` ${c.green}●${c.reset}` : `  `;
      const depthCol = depth > 0 ? c.yellow : c.dim;
      lines.push(`  ${active} ${c.bold}${agent.padEnd(14)}${c.reset} ${depthCol}${depth} queued${c.reset}`);

      if (full && depth > 0) {
        const items = await fetchQueueItems(agent, 3);
        for (const item of items) {
          lines.push(`      ${c.dim}·${c.reset} ${taskSummary(item, false)}`);
        }
      }
    }
  }

  if (stale.length > 0) {
    lines.push('');
    lines.push(`${c.red}${c.bold}⚠ Stale tasks (>15 min): ${stale.join(', ')}${c.reset}`);
    lines.push(`${c.dim}  Run: node mq.js recover${c.reset}`);
  }

  lines.push('');
  return lines.join('\n');
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const argv = process.argv.slice(2);

  const watchIdx   = argv.indexOf('--watch');
  const fullFlag   = argv.includes('--full');
  const agentIdx   = argv.indexOf('--agent');
  const agentFilter = agentIdx !== -1 ? argv[agentIdx + 1] : null;
  const intervalSec = watchIdx !== -1 ? parseInt(argv[watchIdx + 1]) || 5 : null;

  const opts = { full: fullFlag, agentFilter };

  if (intervalSec) {
    if (isTTY) process.stdout.write('\x1b[?25l'); // hide cursor
    const cleanup = () => { if (isTTY) process.stdout.write('\x1b[?25h\n'); process.exit(0); };
    process.on('SIGINT', cleanup);
    process.on('SIGTERM', cleanup);

    while (true) {
      try {
        const out = await render(opts);
        if (isTTY) process.stdout.write('\x1b[H\x1b[2J'); // clear screen
        process.stdout.write(out);
        if (isTTY) process.stdout.write(`${c.dim}  Refreshing every ${intervalSec}s — Ctrl+C to quit${c.reset}\n`);
      } catch (err) {
        process.stdout.write(`${c.red}Error: ${err.message}${c.reset}\n`);
      }
      await new Promise(r => setTimeout(r, intervalSec * 1000));
    }
  } else {
    try {
      process.stdout.write(await render(opts));
    } catch (err) {
      console.error(`${c.red}Error: ${err.message}${c.reset}`);
      process.exit(1);
    }
  }
}

main();
