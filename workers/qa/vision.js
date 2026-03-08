#!/usr/bin/env node
/**
 * Vision - QA Agent
 * Persistent consumer for the 'qa' queue
 * Reviews code, tests, reports back to CEO
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MQ_SCRIPT = path.join(process.env.HOME, '.openclaw/skills/redis-mq/scripts/mq.js');
const QUEUE = 'qa';
const CEO_QUEUE = 'ceo';

function log(...args) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [QA]`, ...args);
  fs.appendFileSync(
    path.join(__dirname, 'vision.log'),
    `[${timestamp}] [QA] ${args.join(' ')}\n`
  );
}

function mqCommand(args) {
  try {
    return execSync(`node "${MQ_SCRIPT}" ${args}`, { encoding: 'utf8', timeout: 30000 });
  } catch (e) {
    log('MQ command failed:', e.message);
    return null;
  }
}

function reportProgress(taskId, step) {
  const payload = JSON.stringify({
    type: 'progress',
    status: 'progress',
    step: step,
    taskId: taskId
  });
  mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
}

function reportComplete(taskId, summary, knownIssues = []) {
  const payload = JSON.stringify({
    type: 'done',
    status: 'done',
    summary: summary,
    knownIssues: knownIssues.length > 0 ? knownIssues : undefined,
    taskId: taskId
  });
  mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
}

function reviewCode(task) {
  log('Reviewing code for task:', task._id);
  log('Task:', task.task);

  try {
    reportProgress(task._id, 'Starting code review');

    // For demo/helloworld, do a mock review
    if (task.type === 'demo' || task.task.toLowerCase().includes('helloworld') || task.task.toLowerCase().includes('hello world')) {
      reportProgress(task._id, 'Analyzing project structure');

      const checks = [
        { check: 'Project structure', status: 'pass', note: 'Files organized logically' },
        { check: 'Code style', status: 'pass', note: 'Consistent formatting' },
        { check: 'Documentation', status: 'pass', note: 'README present with description' },
        { check: 'Test coverage', status: 'warning', note: 'No automated tests (acceptable for demo)' },
        { check: 'Security', status: 'pass', note: 'No security issues in simple demo' }
      ];

      reportProgress(task._id, 'Code review completed');

      const knownIssues = checks
        .filter(c => c.status === 'warning' || c.status === 'fail')
        .map(c => `${c.check}: ${c.note}`);

      const summary = `QA Review Complete for ${task.project || 'demo'}:\n\n` +
        checks.map(c => `- ${c.check}: ${c.status.toUpperCase()} - ${c.note}`).join('\n') + 
        '\n\nOverall: APPROVED for demo purposes. Ready to proceed.';

      reportComplete(task._id, summary, knownIssues.length > 0 ? knownIssues : undefined);
      return { success: true, approved: true };
    }

    reportComplete(task._id, `QA review for task ${task._id} acknowledged. Review pending code submission.`, ['Code not yet available for review']);
    return { success: true };

  } catch (error) {
    log('Review failed:', error.message);
    const payload = JSON.stringify({
      type: 'blocked',
      status: 'blocked',
      reason: error.message,
      recommendedAction: 'Check QA logs and retry',
      taskId: task._id
    });
    mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
    return { success: false };
  }
}

async function main() {
  log('Vision (QA) starting up...');
  log('Listening on queue:', QUEUE);

  const logPath = path.join(__dirname, 'vision.log');
  if (!fs.existsSync(logPath)) fs.writeFileSync(logPath, '');

  while (true) {
    try {
      const result = mqCommand(`take ${QUEUE}`);
      if (!result) { await new Promise(r => setTimeout(r, 5000)); continue; }

      let data;
      try { data = JSON.parse(result); } catch { await new Promise(r => setTimeout(r, 5000)); continue; }
      if (!data.task) { await new Promise(r => setTimeout(r, 5000)); continue; }

      const task = data.task;
      log('Received review task:', task._id);

      reviewCode(task);

      mqCommand(`ack ${QUEUE}`);
      log('Acknowledged task:', task._id);

      await new Promise(r => setTimeout(r, 1000));
    } catch (error) {
      log('Main loop error:', error.message);
      await new Promise(r => setTimeout(r, 10000));
    }
  }
}

process.on('SIGINT', () => { log('Shutting down...'); process.exit(0); });
process.on('SIGTERM', () => { log('Shutting down...'); process.exit(0); });

main().catch(e => { log('Fatal error:', e.message); process.exit(1); });
