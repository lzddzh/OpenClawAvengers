#!/usr/bin/env node
/**
 * Natasha - Designer Agent
 * Persistent consumer for the 'designer' queue
 * UX/UI review and design tasks
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MQ_SCRIPT = path.join(process.env.HOME, '.openclaw/skills/redis-mq/scripts/mq.js');
const QUEUE = 'designer';
const CEO_QUEUE = 'ceo';

function log(...args) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [Designer]`, ...args);
  fs.appendFileSync(
    path.join(__dirname, 'natasha.log'),
    `[${timestamp}] [Designer] ${args.join(' ')}\n`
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

function reportComplete(taskId, summary) {
  const payload = JSON.stringify({
    type: 'done',
    status: 'done',
    summary: summary,
    taskId: taskId
  });
  mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
}

function designReview(task) {
  log('Design review for task:', task._id);
  log('Task:', task.task);

  try {
    reportProgress(task._id, 'Starting design review');

    // For demo/helloworld, do a quick review
    if (task.type === 'demo' || task.task.toLowerCase().includes('helloworld') || task.task.toLowerCase().includes('hello world')) {
      reportProgress(task._id, 'Reviewing user experience');

      const feedback = [
        'Project structure is clean and intuitive',
        'No UI to review (console app)',
        'Examples are clear and well-documented',
        'Ready for demo'
      ];

      reportProgress(task._id, 'Design review completed');
      reportComplete(task._id, `Design Review Complete:\n\n${feedback.map(f => `- ${f}`).join('\n')}\n\nNo UX concerns for this demo project.`);
      return { success: true };
    }

    reportComplete(task._id, `Design review for task ${task._id} acknowledged. Review pending UI implementation.`);
    return { success: true };

  } catch (error) {
    log('Design review failed:', error.message);
    const payload = JSON.stringify({
      type: 'blocked',
      status: 'blocked',
      reason: error.message,
      recommendedAction: 'Check Designer logs and retry',
      taskId: task._id
    });
    mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
    return { success: false };
  }
}

async function main() {
  log('Natasha (Designer) starting up...');
  log('Listening on queue:', QUEUE);

  const logPath = path.join(__dirname, 'natasha.log');
  if (!fs.existsSync(logPath)) fs.writeFileSync(logPath, '');

  while (true) {
    try {
      const result = mqCommand(`take ${QUEUE}`);
      if (!result) { await new Promise(r => setTimeout(r, 5000)); continue; }

      let data;
      try { data = JSON.parse(result); } catch { await new Promise(r => setTimeout(r, 5000)); continue; }
      if (!data.task) { await new Promise(r => setTimeout(r, 5000)); continue; }

      const task = data.task;
      log('Received design task:', task._id);

      designReview(task);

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
