#!/usr/bin/env node
/**
 * dispatch.js — High-level task dispatch for the virtual company
 *
 * Wraps mq.js with typed commands, input validation, and automatic
 * sessions_send wake-ups. Agents use this instead of raw mq.js.
 *
 * Commands:
 *   dispatch.js request <task> [--project <name>] [--path <dir>] [--priority <p>] [--context <ctx>]
 *     Secretary → CEO: dispatch a new feature/task request
 *
 *   dispatch.js plan <taskId> <summary> [--routing trivial|small|medium|large]
 *     CEO → Secretary: send plan for user approval
 *
 *   dispatch.js plan-response <taskId> --approved [--feedback <text>]
 *     Secretary → CEO: relay user's plan approval/rejection
 *
 *   dispatch.js subtask <queue> <taskId> <subtaskId> <task> [--project <name>] [--path <dir>] [--context <ctx>] [--return-to <queue>]
 *     CEO → Dev/Designer: dispatch a subtask
 *
 *   dispatch.js done <summary> [--files <f1,f2>] [--issues <i1,i2>]
 *     Any agent → report task completion to the appropriate queue
 *
 *   dispatch.js progress <summary> [--remaining <est>]
 *     CEO → Secretary: send progress update
 *
 *   dispatch.js blocked <reason> [--action <recommendation>]
 *     Any → Secretary: report blocker
 *
 *   dispatch.js question <question> [--to <queue>] [--context <ctx>]
 *     Any → ask a question (defaults to secretary)
 *
 *   dispatch.js bugs <queue> <parentTaskId> <subtaskId> <bugs...> [--round <n>] [--files <f1,f2>]
 *     QA → Dev: send bug findings
 *
 *   dispatch.js pass <parentTaskId> <subtaskId> [--files <f1,f2>] [--notes <text>] [--ui]
 *     QA → CEO/Designer: approve code
 *
 *   dispatch.js design-pass <parentTaskId> <subtaskId> [--verdict <text>]
 *     Designer → CEO: UX approved
 *
 *   dispatch.js design-fail <parentTaskId> <subtaskId> <issues...> [--round <n>]
 *     Designer → Dev: UX issues found
 *
 *   dispatch.js checkpoint <json>
 *     Save progress checkpoint for current agent
 *
 *   dispatch.js fail <error> [--step <step>] [--tried <what>]
 *     Current agent: nack with error context
 *
 * Environment:
 *   OPENCLAW_AGENT_ID  — current agent's ID (required)
 *   OPENCLAW_QUEUE     — current agent's queue name (required)
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const MQ = path.join(__dirname, '..', '..', 'redis-mq', 'scripts', 'mq.js');
const AGENT_ID = process.env.OPENCLAW_AGENT_ID;
const MY_QUEUE = process.env.OPENCLAW_QUEUE;

// Queue → agent ID mapping
const QUEUE_TO_AGENT = {
  secretary: 'main',
  ceo: 'steve',
  dev: 'ultron',
  qa: 'vision',
  designer: 'natasha',
};

function die(msg) {
  console.error(JSON.stringify({ ok: false, error: msg }));
  process.exit(1);
}

function mq(cmd, args) {
  const result = execSync(`node ${MQ} ${cmd} ${args}`, {
    encoding: 'utf8',
    env: process.env,
    timeout: 30000,
  }).trim();
  return JSON.parse(result);
}

function publish(queue, payload) {
  const json = JSON.stringify(payload);
  const result = mq('publish', `${queue} '${json.replace(/'/g, "'\\''")}'`);
  if (!result.ok) die(`Publish failed: ${result.error}`);
  console.log(JSON.stringify({ ok: true, action: 'published', queue, id: result.id }));
  return result;
}

function wake(queue) {
  // All queues are handled by the always-on queue-daemon.js.
  // It polls every 2s, takes messages, and delivers task content directly
  // to agents. No wake needed — just publish and the daemon picks it up.
  const agentId = QUEUE_TO_AGENT[queue];
  console.log(JSON.stringify({ wake: { agentId: agentId || queue, method: 'daemon', status: 'passive' } }));
}

function checkpoint(data) {
  if (!MY_QUEUE) die('OPENCLAW_QUEUE not set');
  const json = JSON.stringify(data);
  return mq('checkpoint', `${MY_QUEUE} '${json.replace(/'/g, "'\\''")}'`);
}

function ack() {
  if (!MY_QUEUE) die('OPENCLAW_QUEUE not set');
  return mq('ack', MY_QUEUE);
}

function nack(errorData) {
  if (!MY_QUEUE) die('OPENCLAW_QUEUE not set');
  const json = JSON.stringify(errorData);
  return mq('nack', `${MY_QUEUE} '${json.replace(/'/g, "'\\''")}'`);
}

// ── Argument parsing ─────────────────────────────────────────────────────────

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  let i = 0;
  while (i < argv.length) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      // Boolean flag check: if next arg is also a flag or end, treat as true
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = argv[i + 1];
        i++;
      }
    } else {
      positional.push(argv[i]);
    }
    i++;
  }
  return { positional, flags };
}

// ── Commands ─────────────────────────────────────────────────────────────────

const commands = {
  // Secretary → CEO: new feature request
  request({ positional, flags }) {
    const task = positional[0];
    if (!task) die('Usage: dispatch.js request <task> [--project <name>] [--path <dir>] [--context <ctx>]');
    const payload = {
      type: 'feature',
      task,
      project: flags.project || undefined,
      projectPath: flags.path || undefined,
      context: flags.context || undefined,
      priority: flags.priority || 'normal',
    };
    publish('ceo', payload);
    wake('ceo');
  },

  // CEO → Secretary: plan for user approval
  plan({ positional, flags }) {
    const [taskId, ...summaryParts] = positional;
    const summary = summaryParts.join(' ');
    if (!taskId || !summary) die('Usage: dispatch.js plan <taskId> <summary> [--routing trivial|small|medium|large]');
    const payload = {
      type: 'plan-approval',
      taskId,
      plan: summary,
      routing: flags.routing || 'medium',
    };
    publish('secretary', payload);
    wake('secretary');
  },

  // Secretary → CEO: plan approval response
  'plan-response'({ positional, flags }) {
    const [taskId] = positional;
    if (!taskId) die('Usage: dispatch.js plan-response <taskId> --approved [--feedback <text>]');
    publish('ceo', {
      type: 'plan-response',
      taskId,
      approved: !!flags.approved,
      feedback: flags.feedback || undefined,
    });
    wake('ceo');
  },

  // CEO → Dev/Designer: dispatch subtask
  subtask({ positional, flags }) {
    const [queue, parentTaskId, subtaskId, ...taskParts] = positional;
    const task = taskParts.join(' ');
    if (!queue || !parentTaskId || !subtaskId || !task) {
      die('Usage: dispatch.js subtask <queue> <taskId> <subtaskId> <task> [--project <name>] [--path <dir>] [--context <ctx>] [--return-to <queue>]');
    }
    if (!QUEUE_TO_AGENT[queue]) die(`Unknown queue: ${queue}. Valid: ${Object.keys(QUEUE_TO_AGENT).join(', ')}`);
    publish(queue, {
      task,
      parentTaskId,
      subtaskId,
      project: flags.project || undefined,
      projectPath: flags.path || undefined,
      context: flags.context || undefined,
      returnTo: flags['return-to'] || 'qa',
    });
    wake(queue);
  },

  // Any agent → report completion
  done({ positional, flags }) {
    const summary = positional.join(' ');
    if (!summary) die('Usage: dispatch.js done <summary> [--files <f1,f2>] [--issues <i1,i2>]');
    const files = flags.files ? flags.files.split(',') : [];
    const issues = flags.issues ? flags.issues.split(',') : [];
    const payload = {
      status: 'done',
      summary,
      filesChanged: files,
      knownIssues: issues.length ? issues : undefined,
    };
    publish('secretary', payload);
    wake('secretary');
    ack();
  },

  // CEO → Secretary: progress update
  progress({ positional, flags }) {
    const summary = positional.join(' ');
    if (!summary) die('Usage: dispatch.js progress <summary> [--remaining <est>]');
    const payload = {
      status: 'progress',
      summary,
      estimatedRemaining: flags.remaining || undefined,
    };
    publish('secretary', payload);
    wake('secretary');
  },

  // Any → Secretary: blocked
  blocked({ positional, flags }) {
    const reason = positional.join(' ');
    if (!reason) die('Usage: dispatch.js blocked <reason> [--action <recommendation>]');
    const payload = {
      status: 'blocked',
      reason,
      recommendedAction: flags.action || undefined,
    };
    publish('secretary', payload);
    wake('secretary');
  },

  // Any → ask question
  question({ positional, flags }) {
    const question = positional.join(' ');
    if (!question) die('Usage: dispatch.js question <question> [--to <queue>] [--context <ctx>]');
    const target = flags.to || 'secretary';
    const payload = {
      type: 'question',
      question,
      context: flags.context || undefined,
    };
    publish(target, payload);
    wake(target);
  },

  // QA → Dev: bug findings
  bugs({ positional, flags }) {
    const [queue, parentTaskId, subtaskId, ...bugList] = positional;
    if (!queue || !parentTaskId || !subtaskId || !bugList.length) {
      die('Usage: dispatch.js bugs <queue> <parentTaskId> <subtaskId> <bugs...> [--round <n>] [--files <f1,f2>]');
    }
    publish(queue, {
      parentTaskId,
      subtaskId,
      type: 'qa-review',
      qaRound: parseInt(flags.round) || 1,
      qaFindings: {
        status: 'fail',
        bugs: bugList,
        filesReviewed: flags.files ? flags.files.split(',') : [],
      },
    });
    wake(queue);
    ack();
  },

  // QA → CEO or Designer: code approved
  pass({ positional, flags }) {
    const [parentTaskId, subtaskId] = positional;
    if (!parentTaskId || !subtaskId) die('Usage: dispatch.js pass <parentTaskId> <subtaskId> [--files <f1,f2>] [--notes <text>] [--ui]');
    const files = flags.files ? flags.files.split(',') : [];
    const target = flags.ui ? 'designer' : 'ceo';

    if (flags.ui) {
      publish(target, {
        parentTaskId,
        subtaskId,
        type: 'design-review',
        filesChanged: files,
        returnTo: 'ceo',
      });
    } else {
      publish(target, {
        parentTaskId,
        subtaskId,
        type: 'qa-review',
        qaFindings: {
          status: 'pass',
          bugs: [],
          notes: flags.notes ? [flags.notes] : [],
          filesReviewed: files,
        },
      });
    }
    wake(target);
    ack();
  },

  // Designer → CEO: UX approved
  'design-pass'({ positional, flags }) {
    const [parentTaskId, subtaskId] = positional;
    if (!parentTaskId || !subtaskId) die('Usage: dispatch.js design-pass <parentTaskId> <subtaskId> [--verdict <text>]');
    publish('ceo', {
      parentTaskId,
      subtaskId,
      type: 'design-review',
      designFindings: {
        status: 'pass',
        issues: [],
        verdict: flags.verdict || 'Ready to ship',
      },
    });
    wake('ceo');
    ack();
  },

  // Designer → Dev: UX issues
  'design-fail'({ positional, flags }) {
    const [parentTaskId, subtaskId, ...issues] = positional;
    if (!parentTaskId || !subtaskId || !issues.length) {
      die('Usage: dispatch.js design-fail <parentTaskId> <subtaskId> <issues...> [--round <n>]');
    }
    publish('dev', {
      parentTaskId,
      subtaskId,
      type: 'design-review',
      designRound: parseInt(flags.round) || 1,
      designFindings: {
        status: 'fail',
        issues,
        verdict: 'Needs revision',
      },
    });
    wake('dev');
    ack();
  },

  // Dev/Designer → next agent: hand off completed work for review
  handoff({ positional, flags }) {
    const [queue, parentTaskId, subtaskId, ...summaryParts] = positional;
    const summary = summaryParts.join(' ');
    if (!queue || !parentTaskId || !subtaskId || !summary) {
      die('Usage: dispatch.js handoff <queue> <parentTaskId> <subtaskId> <summary> [--files <f1,f2>] [--project <name>] [--path <dir>]');
    }
    if (!QUEUE_TO_AGENT[queue]) die(`Unknown queue: ${queue}. Valid: ${Object.keys(QUEUE_TO_AGENT).join(', ')}`);
    const files = flags.files ? flags.files.split(',') : [];
    publish(queue, {
      parentTaskId,
      subtaskId,
      type: 'review-request',
      summary,
      filesChanged: files,
      project: flags.project || undefined,
      projectPath: flags.path || undefined,
      returnTo: flags['return-to'] || undefined,
    });
    wake(queue);
    ack();
  },

  // Save progress checkpoint
  checkpoint({ positional }) {
    const data = positional[0];
    if (!data) die('Usage: dispatch.js checkpoint <json>');
    const parsed = JSON.parse(data);
    const result = checkpoint(parsed);
    console.log(JSON.stringify({ ok: true, checkpointed: true }));
  },

  // Nack with error
  fail({ positional, flags }) {
    const error = positional.join(' ');
    if (!error) die('Usage: dispatch.js fail <error> [--step <step>] [--tried <what>]');
    nack({
      step: flags.step || undefined,
      error,
      tried: flags.tried || undefined,
    });
  },
};

// ── Main ─────────────────────────────────────────────────────────────────────

const [,, cmd, ...rawArgs] = process.argv;

if (!cmd || !commands[cmd]) {
  const available = Object.keys(commands).join(', ');
  die(`Usage: dispatch.js <${available}> [args...]\nSet OPENCLAW_AGENT_ID and OPENCLAW_QUEUE env vars.`);
}

if (!AGENT_ID) die('OPENCLAW_AGENT_ID not set');

const { positional, flags } = parseArgs(rawArgs);
commands[cmd]({ positional, flags });
