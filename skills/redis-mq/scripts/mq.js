#!/usr/bin/env node
/**
 * mq.js — Redis message queue CLI for OpenClaw agents
 *
 * Commands:
 *   publish <queue> <json>       Push a task to a queue (auto-notifies agent; --no-notify to skip)
 *   take <queue>                 Pop task → moves to processing (safe, recoverable)
 *   checkpoint <queue> <json>    Save progress into the processing key (no file needed)
 *   ack <queue>                  Task done — remove from processing
 *   nack <queue> [errorJson]     Task failed — requeue with error context (escalates after 3)
 *   recover                      Requeue stale processing tasks (>15 min)
 *   status                       Show all queues + in-flight + stale detection
 *   peek <queue>                 Preview next task without consuming
 *   list                         List all queues and their lengths
 *   wait <queue> [timeoutSec]    Block until a task arrives (BLPOP), then move to processing
 *   clear <queue>                Delete all tasks from a queue
 *
 * Message structure (flat):
 *   System fields: _id, _ts, _from, _retries, _errors[], _progress, _processingStarted
 *   Payload fields: everything you publish sits at the top level alongside system fields
 *
 * Example — what an agent sees after `take dev`:
 *   { _id, _ts, _from, _retries, _processingStarted,
 *     type, task, project, projectPath, subtaskId, returnTo, ... }
 */

const net = require('net');

const REDIS_HOST = process.env.MQ_REDIS_HOST || '127.0.0.1';
const REDIS_PORT = parseInt(process.env.MQ_REDIS_PORT || '6380');
const QUEUE_PREFIX = 'openclaw:mq:';
const PROC_PREFIX  = 'openclaw:mq:processing:';
const STALE_MS     = 15 * 60 * 1000; // 15 minutes

// Send a single Redis command, return the parsed RESP value.
function sendRedis(cmd) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(REDIS_PORT, REDIS_HOST);
    client.setEncoding('utf8');
    let buffer = '';

    client.setTimeout(15000);
    client.on('timeout', () => { client.destroy(); reject(new Error('Redis timeout')); });
    client.on('error', reject);
    client.on('data', (chunk) => {
      buffer += chunk;
      const parsed = parseRespStream(buffer);
      if (parsed.complete) {
        client.destroy();
        if (parsed.error) reject(parsed.error);
        else resolve(parsed.value);
      }
    });

    const req = `*${cmd.length}\r\n` +
      cmd.map(p => { const s = String(p); return `$${Buffer.byteLength(s)}\r\n${s}`; }).join('\r\n') +
      '\r\n';
    client.write(req);
  });
}

function parseRespStream(buffer) {
  let pos = 0;

  function readLine() {
    const idx = buffer.indexOf('\r\n', pos);
    if (idx === -1) return null;
    const line = buffer.slice(pos, idx);
    pos = idx + 2;
    return line;
  }

  function parse() {
    if (pos >= buffer.length) return undefined;
    const type = buffer[pos];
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
      if (pos + len + 2 > buffer.length) return undefined;
      const val = buffer.slice(pos, pos + len);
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
    return undefined; // Unknown type or partial
  }

  try {
    const val = parse();
    return { complete: val !== undefined, value: val };
  } catch (err) {
    return { complete: true, error: err };
  }
}

// Poke the heartbeat runner so the target agent wakes up immediately.
// Returns a promise that resolves after the child exits (with a 10s safety timeout).
function notifyAgent(queue) {
  const cmdArgs = ['system', 'event', '--text', `queue:${queue}`, '--mode', 'now', '--json'];
  logNotify(`NOTIFY queue=${queue} | cmd: openclaw ${cmdArgs.join(' ')}`);
  logNotify(`NOTIFY env: PATH=${process.env.PATH}`);
  return new Promise(resolve => {
    try {
      const child = spawn('openclaw', cmdArgs, {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => { stdout += d; });
      child.stderr.on('data', d => { stderr += d; });
      child.on('error', err => {
        logNotify(`NOTIFY SPAWN ERROR queue=${queue} | ${err.message}`);
        resolve();
      });
      child.on('close', code => {
        logNotify(`NOTIFY EXIT queue=${queue} | code=${code} | stdout=${stdout.trim()} | stderr=${stderr.trim()}`);
        resolve();
      });
      child.unref();
      // Safety timeout — don't block publish forever
      setTimeout(() => {
        logNotify(`NOTIFY TIMEOUT queue=${queue} | child did not exit within 10s`);
        resolve();
      }, 10000);
    } catch (err) {
      logNotify(`NOTIFY CATCH ERROR queue=${queue} | ${err.message}`);
      resolve();
    }
  });
}

// Helpers
async function getProcessing(queue) {
  const val = await sendRedis(['GET', PROC_PREFIX + queue]);
  return val ? JSON.parse(val) : null;
}

function parseJsonArg(str) {
  if (!str) return null;
  try { return JSON.parse(str); } catch { return str; }
}

async function main() {
  const [,, cmd, ...args] = process.argv;

  if (!cmd) {
    console.error('Usage: mq.js <publish|take|wait|checkpoint|ack|nack|recover|status|peek|list|clear> [args...]');
    process.exit(1);
  }

  try {

    // ── publish <queue> <json> ─────────────────────────────────────────────────
    if (cmd === 'publish') {
      const noNotify = args.includes('--no-notify');
      const filteredArgs = args.filter(a => a !== '--no-notify');
      const [queue, ...parts] = filteredArgs;
      if (!queue) { console.error('Usage: mq.js publish <queue> <json> [--no-notify]'); process.exit(1); }
      const raw = parts.join(' ');
      const payload = parseJsonArg(raw);
      if (typeof payload !== 'object' || payload === null) {
        console.error('Message must be a JSON object'); process.exit(1);
      }
      const envelope = {
        _id:      Math.random().toString(36).slice(2),
        _ts:      new Date().toISOString(),
        _from:    process.env.OPENCLAW_AGENT_ID || 'unknown',
        _retries: 0,
        ...payload   // payload fields sit at the top level
      };
      const len = await sendRedis(['LPUSH', QUEUE_PREFIX + queue, JSON.stringify(envelope)]);
      console.log(JSON.stringify({ ok: true, queue, id: envelope._id, length: len }));
      if (!noNotify) await notifyAgent(queue);

    // ── take <queue> ───────────────────────────────────────────────────────────
    } else if (cmd === 'take') {
      const [queue] = args;
      if (!queue) { console.error('Usage: mq.js take <queue>'); process.exit(1); }
      const val = await sendRedis(['RPOP', QUEUE_PREFIX + queue]);
      if (!val) { console.log(JSON.stringify({ ok: true, task: null })); return; }
      const task = JSON.parse(val);
      task._processingStarted = new Date().toISOString();
      await sendRedis(['SET', PROC_PREFIX + queue, JSON.stringify(task)]);
      console.log(JSON.stringify({ ok: true, task }));

    // ── wait <queue> [timeoutSec] ──────────────────────────────────────────────
    // Block until a task arrives using BLPOP (instant pickup, no polling).
    // Moves the task to processing just like `take`.
    // Default timeout: 55 seconds (fits inside a 1-minute heartbeat window).
    } else if (cmd === 'wait') {
      const [queue, timeoutArg] = args;
      if (!queue) { console.error('Usage: mq.js wait <queue> [timeoutSec]'); process.exit(1); }
      const timeout = parseInt(timeoutArg) || 55;

      // BRPOP needs a persistent connection — can't reuse sendRedis (it closes after one reply)
      const result = await new Promise((resolve, reject) => {
        const client = net.createConnection(REDIS_PORT, REDIS_HOST);
        client.setEncoding('utf8');
        let buffer = '';

        client.setTimeout((timeout + 5) * 1000);
        client.on('timeout', () => { client.destroy(); resolve(null); });
        client.on('error', (err) => { client.destroy(); reject(err); });
        client.on('data', (chunk) => {
          buffer += chunk;
          const parsed = parseRespStream(buffer);
          if (parsed.complete) {
            client.destroy();
            if (parsed.error) reject(parsed.error);
            else resolve(parsed.value);
          }
        });

        // BRPOP pops from the tail (FIFO order, same as RPOP in take)
        const req = `*3\r\n$5\r\nBRPOP\r\n` +
          `$${Buffer.byteLength(QUEUE_PREFIX + queue)}\r\n${QUEUE_PREFIX + queue}\r\n` +
          `$${Buffer.byteLength(String(timeout))}\r\n${timeout}\r\n`;
        client.write(req);
      });

      if (!result) {
        console.log(JSON.stringify({ ok: true, task: null }));
      } else {
        // BRPOP returns [key, value]
        const val = result[1];
        const task = JSON.parse(val);
        task._processingStarted = new Date().toISOString();
        await sendRedis(['SET', PROC_PREFIX + queue, JSON.stringify(task)]);
        console.log(JSON.stringify({ ok: true, task }));
      }

    // ── checkpoint <queue> <json> ──────────────────────────────────────────────
    // Save agent progress into the processing key.
    // On crash + recover, this progress comes back with the task — no files needed.
    } else if (cmd === 'checkpoint') {
      const [queue, ...parts] = args;
      if (!queue || !parts.length) { console.error('Usage: mq.js checkpoint <queue> <json>'); process.exit(1); }
      const progress = parseJsonArg(parts.join(' '));
      const task = await getProcessing(queue);
      if (!task) { console.log(JSON.stringify({ ok: false, error: 'No task in processing' })); return; }
      task._progress = progress;
      await sendRedis(['SET', PROC_PREFIX + queue, JSON.stringify(task)]);
      console.log(JSON.stringify({ ok: true, checkpointed: true, taskId: task._id }));

    // ── ack <queue> ────────────────────────────────────────────────────────────
    } else if (cmd === 'ack') {
      const [queue] = args;
      if (!queue) { console.error('Usage: mq.js ack <queue>'); process.exit(1); }
      const task = await getProcessing(queue);
      if (!task) { console.log(JSON.stringify({ ok: true, wasProcessing: false })); return; }
      await sendRedis(['DEL', PROC_PREFIX + queue]);
      console.log(JSON.stringify({ ok: true, acked: true, taskId: task._id }));

    // ── nack <queue> [errorJson] ───────────────────────────────────────────────
    } else if (cmd === 'nack') {
      const [queue, ...errorParts] = args;
      if (!queue) { console.error('Usage: mq.js nack <queue> [errorJson]'); process.exit(1); }
      const task = await getProcessing(queue);
      if (!task) { console.log(JSON.stringify({ ok: true, wasProcessing: false })); return; }

      task._retries = (task._retries || 0) + 1;
      delete task._processingStarted;
      delete task._progress; // progress is stale after a failure

      if (errorParts.length > 0) {
        task._errors = task._errors || [];
        task._errors.push({
          attempt: task._retries,
          ts:      new Date().toISOString(),
          error:   parseJsonArg(errorParts.join(' '))
        });
      }

      await sendRedis(['DEL', PROC_PREFIX + queue]);

      if (task._retries >= 3) {
        task._escalated = true;
        task._escalationReason = `Failed ${task._retries} times on queue "${queue}"`;
        await sendRedis(['LPUSH', QUEUE_PREFIX + 'secretary', JSON.stringify(task)]);
        console.log(JSON.stringify({ ok: true, escalated: true, retries: task._retries }));
      } else {
        await sendRedis(['LPUSH', QUEUE_PREFIX + queue, JSON.stringify(task)]);
        console.log(JSON.stringify({ ok: true, requeued: true, retries: task._retries }));
      }

    // ── recover ────────────────────────────────────────────────────────────────
    // Requeue stale processing tasks. Progress (_progress) is already in the key —
    // no files, no hardcoded paths.
    } else if (cmd === 'recover') {
      const keys = await sendRedis(['KEYS', PROC_PREFIX + '*']) || [];
      const recovered = [];

      for (const key of keys) {
        const val = await sendRedis(['GET', key]);
        if (!val) continue;
        const task = JSON.parse(val);
        const elapsed = Date.now() - new Date(task._processingStarted).getTime();
        if (elapsed <= STALE_MS) continue;

        const agent = key.replace(PROC_PREFIX, '');
        task._retries = (task._retries || 0) + 1;
        delete task._processingStarted;
        task._recoveredAt = new Date().toISOString();
        // _progress is preserved — agent resumes from where it left off

        await sendRedis(['DEL', key]);

        if (task._retries >= 3) {
          task._escalated = true;
          task._escalationReason = `Stale after ${task._retries} attempts on "${agent}"`;
          await sendRedis(['LPUSH', QUEUE_PREFIX + 'secretary', JSON.stringify(task)]);
          recovered.push({ agent, taskId: task._id, action: 'escalated' });
        } else {
          await sendRedis(['LPUSH', QUEUE_PREFIX + agent, JSON.stringify(task)]);
          recovered.push({ agent, taskId: task._id, action: 'requeued', retries: task._retries, hasProgress: !!task._progress });
        }
      }

      console.log(JSON.stringify({ ok: true, recovered }));

    // ── status ─────────────────────────────────────────────────────────────────
    } else if (cmd === 'status') {
      const allKeys = await sendRedis(['KEYS', QUEUE_PREFIX + '*']) || [];
      const queues = {}, processing = {}, stale = [];

      for (const key of allKeys) {
        const name = key.replace(QUEUE_PREFIX, '');
        if (name.startsWith('processing:')) {
          const agent = name.replace('processing:', '');
          const val = await sendRedis(['GET', key]);
          if (!val) continue;
          const task = JSON.parse(val);
          const elapsed = Date.now() - new Date(task._processingStarted).getTime();
          processing[agent] = { taskId: task._id, since: task._processingStarted, retries: task._retries || 0, hasProgress: !!task._progress };
          if (elapsed > STALE_MS) stale.push({ agent, taskId: task._id, elapsed: Math.round(elapsed / 60000) + 'min' });
        } else {
          queues[name] = await sendRedis(['LLEN', key]);
        }
      }

      console.log(JSON.stringify({ ok: true, queues, processing, stale }));

    // ── peek <queue> ───────────────────────────────────────────────────────────
    } else if (cmd === 'peek') {
      const [queue] = args;
      if (!queue) { console.error('Usage: mq.js peek <queue>'); process.exit(1); }
      const val = await sendRedis(['LINDEX', QUEUE_PREFIX + queue, '-1']);
      console.log(JSON.stringify({ ok: true, task: val ? JSON.parse(val) : null }));

    // ── list ───────────────────────────────────────────────────────────────────
    } else if (cmd === 'list') {
      const allKeys = await sendRedis(['KEYS', QUEUE_PREFIX + '*']) || [];
      const queues = {};
      for (const key of allKeys) {
        if (key.includes(':processing:')) continue;
        queues[key.replace(QUEUE_PREFIX, '')] = await sendRedis(['LLEN', key]);
      }
      console.log(JSON.stringify({ ok: true, queues }));

    // ── clear <queue> ──────────────────────────────────────────────────────────
    } else if (cmd === 'clear') {
      const [queue] = args;
      if (!queue) { console.error('Usage: mq.js clear <queue>'); process.exit(1); }
      await sendRedis(['DEL', QUEUE_PREFIX + queue]);
      console.log(JSON.stringify({ ok: true, queue, cleared: true }));

    } else {
      console.error(`Unknown command: ${cmd}`);
      process.exit(1);
    }

  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }
}

main();
