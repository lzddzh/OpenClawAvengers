#!/usr/bin/env node
/**
 * queue-daemon.js — Universal queue dispatcher for the virtual company.
 *
 * Watches ALL agent queues (secretary, ceo, dev, qa, designer).
 * Takes messages and delivers them directly to the target agent.
 *
 * - Secretary: Jarvis generates NL response → relay to Telegram → ack
 * - Others:    Send task content to agent via gateway → agent processes →
 *              agent acks via dispatch.js when done
 *
 * Uses a persistent Redis connection (no per-command process spawning).
 *
 * Usage:
 *   node ~/.openclaw/scripts/queue-daemon.js
 *
 * Managed by: launchd (com.openclaw.queue-daemon)
 */

const { execSync } = require('child_process');
const { randomUUID } = require('crypto');
const net = require('net');
const path = require('path');
const fs = require('fs');

// ── Config ────────────────────────────────────────────────────────────────────

const REDIS_HOST = '127.0.0.1';
const REDIS_PORT = 6380;
const QUEUE_PREFIX = 'openclaw:mq:';
const PROC_PREFIX = 'openclaw:mq:processing:';
const OPENCLAW_CONFIG = path.join(process.env.HOME, '.openclaw', 'openclaw.json');

const QUEUES = ['secretary', 'ceo', 'dev', 'qa', 'designer'];

const QUEUE_TO_AGENT = {
  secretary: 'main',
  ceo:       'steve',
  dev:       'ultron',
  qa:        'vision',
  designer:  'natasha',
};

// Lua script: atomic RPOP + SET (take a message and move to processing)
const TAKE_LUA = `
  local val = redis.call('RPOP', KEYS[1])
  if not val then return nil end
  local task = cjson.decode(val)
  task['_processingStarted'] = ARGV[1]
  local encoded = cjson.encode(task)
  redis.call('SET', KEYS[2], encoded)
  return encoded
`;

// Resolve openclaw CLI full path
let OPENCLAW_BIN = 'openclaw';
try {
  OPENCLAW_BIN = execSync('which openclaw', { encoding: 'utf8', timeout: 5000, stdio: 'pipe' }).trim() || 'openclaw';
} catch (_) {
  for (const p of ['/opt/homebrew/bin/openclaw', '/usr/local/bin/openclaw']) {
    if (fs.existsSync(p)) { OPENCLAW_BIN = p; break; }
  }
}

// Telegram config (for secretary relay)
let TG_BOT_TOKEN, TG_CHAT_ID;
try {
  const cfg = JSON.parse(fs.readFileSync(OPENCLAW_CONFIG, 'utf8'));
  TG_BOT_TOKEN = cfg.channels?.telegram?.accounts?.default?.botToken;
  TG_CHAT_ID = process.env.OPENCLAW_TELEGRAM_CHAT_ID || '5835887041';
} catch (e) {
  log('FATAL: cannot read openclaw.json: ' + e.message);
  process.exit(1);
}

if (!TG_BOT_TOKEN) {
  log('FATAL: no Telegram bot token found in openclaw.json');
  process.exit(1);
}

// ── Persistent Redis Connection ──────────────────────────────────────────────

let redisClient = null;
let redisReady = false;
let pendingCallbacks = [];

function connectRedis() {
  if (redisClient) {
    try { redisClient.destroy(); } catch (_) {}
  }
  redisReady = false;
  redisClient = net.createConnection(REDIS_PORT, REDIS_HOST);
  // Do NOT use setEncoding — keep raw Buffers for correct RESP byte-length parsing

  let buffer = Buffer.alloc(0);

  redisClient.on('connect', () => {
    redisReady = true;
    log('Redis connected');
  });

  redisClient.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    // Process all complete responses in the buffer
    while (pendingCallbacks.length > 0) {
      const parsed = parseResp(buffer);
      if (!parsed.complete) break;
      buffer = buffer.slice(parsed.consumed);
      const cb = pendingCallbacks.shift();
      if (parsed.error) cb.reject(parsed.error);
      else cb.resolve(parsed.value);
    }
  });

  redisClient.on('error', (err) => {
    log(`Redis connection error: ${err.message}`);
    redisReady = false;
    // Reject all pending callbacks
    while (pendingCallbacks.length) {
      pendingCallbacks.shift().reject(err);
    }
    setTimeout(connectRedis, 2000);
  });

  redisClient.on('close', () => {
    redisReady = false;
    setTimeout(connectRedis, 2000);
  });
}

function redis(cmd) {
  return new Promise((resolve, reject) => {
    if (!redisReady || !redisClient || redisClient.destroyed) {
      return reject(new Error('Redis not connected'));
    }
    pendingCallbacks.push({ resolve, reject });
    const req = `*${cmd.length}\r\n` +
      cmd.map(p => { const s = String(p); return `$${Buffer.byteLength(s)}\r\n${s}`; }).join('\r\n') +
      '\r\n';
    redisClient.write(req);
  });
}

// Parse RESP protocol from a raw Buffer (byte-accurate for bulk strings)
function parseResp(buf) {
  let pos = 0;

  function readLine() {
    const crlfPos = buf.indexOf('\r\n', pos, 'utf8');
    // Buffer.indexOf for a string searches by byte position
    // But we need to find \r\n as bytes
    for (let i = pos; i < buf.length - 1; i++) {
      if (buf[i] === 0x0d && buf[i + 1] === 0x0a) { // \r\n
        const line = buf.slice(pos, i).toString('utf8');
        pos = i + 2;
        return line;
      }
    }
    return null;
  }

  function parse() {
    if (pos >= buf.length) return undefined;
    const type = String.fromCharCode(buf[pos]);
    if (type === '+' || type === '-' || type === ':') {
      const line = readLine();
      if (line === null) return undefined;
      const val = line.slice(1);
      if (type === '-') throw new Error(val);
      if (type === ':') return parseInt(val);
      return val;
    }
    if (type === '$') {
      const line = readLine();
      if (line === null) return undefined;
      const len = parseInt(line.slice(1));
      if (len === -1) return null;
      if (pos + len + 2 > buf.length) return undefined;
      const val = buf.slice(pos, pos + len).toString('utf8');
      pos += len + 2;
      return val;
    }
    if (type === '*') {
      const line = readLine();
      if (line === null) return undefined;
      const count = parseInt(line.slice(1));
      if (count === -1) return null;
      const arr = [];
      for (let i = 0; i < count; i++) {
        const val = parse();
        if (val === undefined) return undefined;
        arr.push(val);
      }
      return arr;
    }
    return undefined;
  }

  try {
    const val = parse();
    return { complete: val !== undefined, value: val, consumed: pos };
  } catch (err) {
    return { complete: true, error: err, consumed: pos };
  }
}

// ── Redis MQ operations (using persistent connection) ────────────────────────

async function mqTake(queue) {
  const now = new Date().toISOString();
  const result = await redis([
    'EVAL', TAKE_LUA, '2',
    QUEUE_PREFIX + queue, PROC_PREFIX + queue,
    now
  ]);
  if (!result) return null;
  return JSON.parse(result);
}

async function mqAck(queue) {
  await redis(['DEL', PROC_PREFIX + queue]);
}

async function mqNack(queue, errorData) {
  const val = await redis(['GET', PROC_PREFIX + queue]);
  if (!val) return;
  const task = JSON.parse(val);
  task._retries = (task._retries || 0) + 1;
  if (!task._errors) task._errors = [];
  task._errors.push(errorData);
  delete task._processingStarted;
  delete task._progress;
  if (task._retries >= 3) {
    task._escalated = true;
    task._escalationReason = `Failed ${task._retries} times`;
    await redis(['LPUSH', QUEUE_PREFIX + 'secretary', JSON.stringify(task)]);
  } else {
    await redis(['LPUSH', QUEUE_PREFIX + queue, JSON.stringify(task)]);
  }
  await redis(['DEL', PROC_PREFIX + queue]);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function sendTelegram(text) {
  try {
    const url = `https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`;
    const body = JSON.stringify({ chat_id: TG_CHAT_ID, text, parse_mode: 'Markdown' });
    execSync(
      `curl -s -X POST '${url}' -H 'Content-Type: application/json' -d '${body.replace(/'/g, "'\\''")}'`,
      { encoding: 'utf8', timeout: 15000, stdio: 'pipe' }
    );
    return true;
  } catch (_) {
    // Retry without Markdown
    try {
      const url = `https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`;
      const body = JSON.stringify({ chat_id: TG_CHAT_ID, text });
      execSync(
        `curl -s -X POST '${url}' -H 'Content-Type: application/json' -d '${body.replace(/'/g, "'\\''")}'`,
        { encoding: 'utf8', timeout: 15000, stdio: 'pipe' }
      );
      return true;
    } catch (e) {
      log(`TELEGRAM_ERROR: ${e.message.slice(0, 200)}`);
      return false;
    }
  }
}

function callAgent(agentId, message, expectFinal = false, timeout = 30000) {
  const key = `daemon-${randomUUID().slice(0, 8)}`;
  const params = JSON.stringify({
    agentId,
    sessionKey: `agent:${agentId}:main`,
    message,
    idempotencyKey: key,
  });
  const flags = expectFinal ? '--expect-final --json' : '';
  const cliTimeout = timeout + 10000;
  try {
    const raw = execSync(
      `${OPENCLAW_BIN} gateway call agent --params '${params.replace(/'/g, "'\\''")}' --timeout ${timeout} ${flags}`,
      { encoding: 'utf8', timeout: cliTimeout, stdio: 'pipe' }
    );
    if (expectFinal) {
      const jsonStart = raw.indexOf('{');
      const cleaned = jsonStart >= 0 ? raw.slice(jsonStart) : raw;
      const res = JSON.parse(cleaned);
      return (res?.result?.payloads || [])
        .filter(p => p.text)
        .map(p => p.text);
    }
    return true;
  } catch (e) {
    log(`AGENT_CALL_ERROR (${agentId}): ${(e.stderr || e.message || '').slice(0, 300)}`);
    return expectFinal ? [] : false;
  }
}

// ── Secretary handler (Jarvis NL → Telegram) ─────────────────────────────────

function buildSecretaryPrompt(msg) {
  if (msg.type === 'plan-approval') {
    return [
      `Steve (CEO) has submitted a plan for your approval.`,
      ``, `Task ID: ${msg.taskId}`, `Routing: ${msg.routing || 'medium'}`,
      `Plan: ${msg.plan}`, ``,
      `Summarize this plan to the user concisely and ask for their approval. Keep your Jarvis personality.`,
    ].join('\n');
  }
  if (msg.status === 'done') {
    // summary may be a JSON string — try to extract readable text
    let summary = msg.summary;
    if (typeof summary === 'string' && summary.startsWith('{')) {
      try { const parsed = JSON.parse(summary); summary = parsed.summary || summary; } catch (_) {}
    }
    // filesChanged may be array, object, or string
    let files = 'none listed';
    if (Array.isArray(msg.filesChanged)) files = msg.filesChanged.join(', ') || 'none listed';
    else if (typeof msg.filesChanged === 'object' && msg.filesChanged) files = Object.keys(msg.filesChanged).join(', ') || 'none listed';
    else if (typeof msg.filesChanged === 'string') files = msg.filesChanged;

    return [
      `A task has been completed.`, ``,
      `Summary: ${summary}`,
      `Files changed: ${files}`,
      msg.knownIssues?.length ? `Known issues: ${Array.isArray(msg.knownIssues) ? msg.knownIssues.join(', ') : msg.knownIssues}` : '',
      ``, `Report this completion to the user naturally. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.status === 'progress') {
    return [
      `Progress update from the team:`, ``, msg.summary,
      msg.estimatedRemaining ? `Estimated remaining: ${msg.estimatedRemaining}` : '',
      ``, `Relay this to the user naturally. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.status === 'blocked') {
    return [
      `An agent is blocked:`, ``, `Reason: ${msg.reason}`,
      msg.recommendedAction ? `Recommended action: ${msg.recommendedAction}` : '',
      ``, `Alert the user about this blocker. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.type === 'question') {
    return [
      `An agent has a question for the user:`, ``, msg.question,
      msg.context ? `Context: ${msg.context}` : '',
      ``, `Relay this question to the user. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  return `New message from the team:\n\n${JSON.stringify(msg, null, 2)}\n\nSummarize and relay to the user in natural language. Keep your Jarvis personality.`;
}

function buildSecretaryFallback(msg) {
  if (msg.type === 'plan-approval') return `Sir, Steve has proposed a plan for task ${msg.taskId}: ${(msg.plan || '').slice(0, 300)}. Shall I approve it?`;
  if (msg.status === 'done') {
    let summary = msg.summary || 'No summary provided.';
    if (typeof summary === 'string' && summary.startsWith('{')) {
      try { const parsed = JSON.parse(summary); summary = parsed.summary || summary; } catch (_) {}
    }
    return `Task complete: ${summary}`;
  }
  if (msg.status === 'progress') return `Progress update: ${msg.summary}`;
  if (msg.status === 'blocked') return `Blocker: ${msg.reason}`;
  if (msg.type === 'question') return `Question from the team: ${msg.question}`;
  return `Update from the team: ${JSON.stringify(msg).slice(0, 300)}`;
}

async function handleSecretary(msg) {
  const prompt = buildSecretaryPrompt(msg);
  const texts = callAgent('main', prompt, true, 120000);

  if (texts.length) {
    log(`JARVIS responded (${texts.join('').length} chars)`);
    sendTelegram(texts.join('\n\n'));
  } else {
    log('JARVIS no response, sending fallback');
    sendTelegram(buildSecretaryFallback(msg));
  }

  // Daemon acks secretary messages (Jarvis doesn't need to)
  try {
    await mqAck('secretary');
    log(`ACK secretary id=${msg._id}`);
  } catch (e) {
    log(`ACK_ERROR secretary id=${msg._id}: ${e.message.slice(0, 200)}`);
  }
}

// ── Non-secretary handler (deliver task to agent) ────────────────────────────

function buildAgentMessage(queue, msg) {
  const now = new Date();
  const timeStr = now.toLocaleDateString('en-US', { weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit' }) + ' ' +
    now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });

  const taskFields = Object.entries(msg)
    .filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => `  ${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`)
    .join('\n');

  const errorContext = msg._errors?.length
    ? `\n\nPrevious errors (don't repeat these approaches):\n${msg._errors.map(e => `  - ${e.error || JSON.stringify(e)}`).join('\n')}`
    : '';

  const progressContext = msg._progress
    ? `\n\nResume from checkpoint:\n  ${JSON.stringify(msg._progress)}`
    : '';

  return [
    `[${timeStr}] TASK DELIVERED BY QUEUE DAEMON — already taken from your ${queue} queue.`,
    `Do NOT run "mq.js take ${queue}" — the task is already in processing.`,
    `When done, use dispatch.js (done/pass/bugs/design-pass/design-fail/fail) which will ack automatically.`,
    ``,
    `Task details:`,
    `  _id: ${msg._id}`,
    `  _from: ${msg._from || 'unknown'}`,
    `  _retries: ${msg._retries || 0}`,
    taskFields,
    errorContext,
    progressContext,
  ].filter(Boolean).join('\n');
}

async function handleAgent(queue, msg) {
  const agentId = QUEUE_TO_AGENT[queue];
  const message = buildAgentMessage(queue, msg);

  // Fire-and-forget: send task to agent, don't wait for completion.
  const sent = callAgent(agentId, message, false, 30000);

  if (sent) {
    log(`DELIVERED ${queue}→${agentId} id=${msg._id} type=${msg.type || msg.status || '?'}`);
  } else {
    // Agent call failed — nack so it gets retried
    log(`DELIVERY_FAILED ${queue}→${agentId} id=${msg._id}, nacking for retry`);
    try {
      await mqNack(queue, { error: 'daemon delivery failed', agent: agentId });
    } catch (e) {
      log(`NACK_ERROR ${queue} id=${msg._id}: ${e.message.slice(0, 200)}`);
    }
  }
}

// ── Main Loop ─────────────────────────────────────────────────────────────────

let running = true;

process.on('SIGTERM', () => { log('SIGTERM received, shutting down...'); running = false; });
process.on('SIGINT', () => { log('SIGINT received, shutting down...'); running = false; });

// Connect to Redis first, then start polling
connectRedis();

// Wait for Redis connection before starting the loop
async function waitForRedis() {
  while (!redisReady) {
    await sleep(100);
  }
}

let pollCount = 0;

async function loop() {
  await waitForRedis();
  log(`Queue daemon started (queues=${QUEUES.join(',')} openclaw=${OPENCLAW_BIN})`);

  while (running) {
    let processed = false;
    pollCount++;

    // Heartbeat log every ~60s (30 cycles × 2s sleep)
    if (pollCount % 30 === 0) {
      log(`HEARTBEAT poll=${pollCount}`);
    }

    for (const queue of QUEUES) {
      if (!running) break;

      let task;
      try {
        task = await mqTake(queue);
      } catch (e) {
        // Redis errors — log and continue
        if (e.message !== 'Redis not connected') {
          log(`TAKE_ERROR ${queue}: ${e.message.slice(0, 100)}`);
        }
        continue;
      }

      if (!task) continue;

      log(`TOOK ${queue} id=${task._id} type=${task.type || task.status || '?'} from=${task._from || '?'}`);
      processed = true;

      try {
        if (queue === 'secretary') {
          await handleSecretary(task);
        } else {
          await handleAgent(queue, task);
        }
      } catch (e) {
        log(`HANDLER_ERROR ${queue} id=${task._id}: ${e.message.slice(0, 300)}`);
      }
    }

    // If no messages in any queue, sleep before next poll cycle
    if (!processed) {
      await sleep(2000);
    }
  }

  log('Queue daemon stopped.');
  if (redisClient) redisClient.destroy();
}

loop().catch(e => {
  log(`FATAL: ${e.message}`);
  process.exit(1);
});
