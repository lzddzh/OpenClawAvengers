#!/usr/bin/env node
/**
 * secretary-daemon.js — Persistent poller for the secretary queue.
 *
 * Blocks on the secretary queue (BRPOP via mq.js wait), takes messages,
 * asks Jarvis for a natural-language response via the gateway agent method,
 * relays the response to Telegram, and acks. Loops forever.
 *
 * This replaces the fragile _wake-secretary background spawn mechanism.
 *
 * Usage:
 *   node ~/.openclaw/scripts/secretary-daemon.js
 *
 * Environment:
 *   OPENCLAW_TELEGRAM_CHAT_ID — override Telegram chat ID (default: 5835887041)
 *
 * Logs to stdout (pipe to a log file or use launchd).
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// ── Config ────────────────────────────────────────────────────────────────────

const MQ = path.join(process.env.HOME, '.openclaw', 'skills', 'redis-mq', 'scripts', 'mq.js');
const OPENCLAW_CONFIG = path.join(process.env.HOME, '.openclaw', 'openclaw.json');

// Resolve openclaw CLI full path
let OPENCLAW_BIN = 'openclaw';
try {
  OPENCLAW_BIN = execSync('which openclaw', { encoding: 'utf8', timeout: 5000, stdio: 'pipe' }).trim() || 'openclaw';
} catch (_) {
  for (const p of ['/opt/homebrew/bin/openclaw', '/usr/local/bin/openclaw']) {
    if (fs.existsSync(p)) { OPENCLAW_BIN = p; break; }
  }
}

// Telegram config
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

// ── Helpers ───────────────────────────────────────────────────────────────────

function log(msg) {
  const ts = new Date().toISOString();
  console.log(`[${ts}] ${msg}`);
}

function mq(cmd, args = '') {
  const result = execSync(`node ${MQ} ${cmd} ${args}`, {
    encoding: 'utf8',
    timeout: 65000, // wait command can take up to 55s
    stdio: 'pipe',
  }).trim();
  return JSON.parse(result);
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
  } catch (e) {
    // Retry without Markdown parse_mode (in case of formatting errors)
    try {
      const url = `https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`;
      const body = JSON.stringify({ chat_id: TG_CHAT_ID, text });
      execSync(
        `curl -s -X POST '${url}' -H 'Content-Type: application/json' -d '${body.replace(/'/g, "'\\''")}'`,
        { encoding: 'utf8', timeout: 15000, stdio: 'pipe' }
      );
      return true;
    } catch (e2) {
      log(`TELEGRAM_ERROR: ${e2.message.slice(0, 200)}`);
      return false;
    }
  }
}

// ── Jarvis NL Generation ──────────────────────────────────────────────────────

function buildPrompt(msg) {
  if (msg.type === 'plan-approval') {
    return [
      `Steve (CEO) has submitted a plan for your approval.`,
      ``,
      `Task ID: ${msg.taskId}`,
      `Routing: ${msg.routing || 'medium'}`,
      `Plan: ${msg.plan}`,
      ``,
      `Summarize this plan to the user concisely and ask for their approval. Keep your Jarvis personality.`,
    ].join('\n');
  }
  if (msg.status === 'done') {
    return [
      `A task has been completed.`,
      ``,
      `Summary: ${msg.summary}`,
      `Files changed: ${(msg.filesChanged || []).join(', ') || 'none listed'}`,
      msg.knownIssues?.length ? `Known issues: ${msg.knownIssues.join(', ')}` : '',
      ``,
      `Report this completion to the user naturally. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.status === 'progress') {
    return [
      `Progress update from the team:`,
      ``,
      msg.summary,
      msg.estimatedRemaining ? `Estimated remaining: ${msg.estimatedRemaining}` : '',
      ``,
      `Relay this to the user naturally. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.status === 'blocked') {
    return [
      `An agent is blocked:`,
      ``,
      `Reason: ${msg.reason}`,
      msg.recommendedAction ? `Recommended action: ${msg.recommendedAction}` : '',
      ``,
      `Alert the user about this blocker. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  if (msg.type === 'question') {
    return [
      `An agent has a question for the user:`,
      ``,
      msg.question,
      msg.context ? `Context: ${msg.context}` : '',
      ``,
      `Relay this question to the user. Keep your Jarvis personality.`,
    ].filter(Boolean).join('\n');
  }
  // Generic fallback
  return `New message from the team:\n\n${JSON.stringify(msg, null, 2)}\n\nSummarize and relay to the user in natural language. Keep your Jarvis personality.`;
}

function buildFallback(msg) {
  if (msg.type === 'plan-approval') {
    return `Sir, Steve has proposed a plan for task ${msg.taskId}: ${(msg.plan || '').slice(0, 300)}. Shall I approve it?`;
  }
  if (msg.status === 'done') {
    return `Task complete: ${msg.summary || 'No summary provided.'}`;
  }
  if (msg.status === 'progress') {
    return `Progress update: ${msg.summary}`;
  }
  if (msg.status === 'blocked') {
    return `Blocker: ${msg.reason}`;
  }
  if (msg.type === 'question') {
    return `Question from the team: ${msg.question}`;
  }
  return `Update from the team: ${JSON.stringify(msg).slice(0, 300)}`;
}

function askJarvis(prompt) {
  const { randomUUID } = require('crypto');
  const key = `daemon-${randomUUID().slice(0, 8)}`;
  const params = JSON.stringify({
    agentId: 'main',
    sessionKey: 'agent:main:main',
    message: prompt,
    idempotencyKey: key,
  });
  try {
    const raw = execSync(
      `${OPENCLAW_BIN} gateway call agent --params '${params.replace(/'/g, "'\\''")}' --timeout 120000 --expect-final --json`,
      { encoding: 'utf8', timeout: 130000, stdio: 'pipe' }
    );
    const jsonStart = raw.indexOf('{');
    const cleaned = jsonStart >= 0 ? raw.slice(jsonStart) : raw;
    const res = JSON.parse(cleaned);
    const texts = (res?.result?.payloads || [])
      .filter(p => p.text)
      .map(p => p.text);
    return texts.length ? texts.join('\n\n') : null;
  } catch (e) {
    log(`JARVIS_ERROR: ${(e.stderr || e.message || '').slice(0, 300)}`);
    return null;
  }
}

// ── Main Loop ─────────────────────────────────────────────────────────────────

let running = true;

process.on('SIGTERM', () => { log('SIGTERM received, shutting down...'); running = false; });
process.on('SIGINT', () => { log('SIGINT received, shutting down...'); running = false; });

log(`Secretary daemon started (openclaw=${OPENCLAW_BIN}, chat=${TG_CHAT_ID})`);

async function loop() {
  while (running) {
    let result;
    try {
      // Block for up to 55s waiting for a message
      result = mq('wait', 'secretary 55');
    } catch (e) {
      const err = e.message || '';
      if (err.includes('timeout') || err.includes('BRPOP')) {
        // Normal: BRPOP timed out, no messages. Loop again.
        continue;
      }
      log(`MQ_WAIT_ERROR: ${err.slice(0, 300)}`);
      // Back off on unexpected errors
      await new Promise(r => setTimeout(r, 5000));
      continue;
    }

    // BRPOP timeout returns null/empty
    if (!result.ok || !result.task) {
      continue;
    }

    const msg = result.task;
    log(`TOOK id=${msg._id} type=${msg.type || msg.status || 'unknown'} from=${msg._from || '?'}`);

    // Ask Jarvis for natural language response
    const prompt = buildPrompt(msg);
    const jarvisText = askJarvis(prompt);

    if (jarvisText) {
      log(`JARVIS responded (${jarvisText.length} chars)`);
      sendTelegram(jarvisText);
    } else {
      log('JARVIS no response, sending fallback');
      sendTelegram(buildFallback(msg));
    }

    // Ack the message
    try {
      mq('ack', 'secretary');
      log(`ACK id=${msg._id}`);
    } catch (e) {
      log(`ACK_ERROR id=${msg._id}: ${e.message.slice(0, 200)}`);
      // Message stays in processing — will be recovered by stale detection
    }
  }

  log('Secretary daemon stopped.');
}

loop().catch(e => {
  log(`FATAL: ${e.message}`);
  process.exit(1);
});
