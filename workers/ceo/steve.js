#!/usr/bin/env node
/**
 * Steve Rogers - CEO Agent
 * Persistent consumer for the 'ceo' queue
 * Plans tasks, breaks them down, dispatches to team
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MQ_SCRIPT = path.join(process.env.HOME, '.openclaw/skills/redis-mq/scripts/mq.js');
const QUEUE = 'ceo';
const SECRETARY_QUEUE = 'secretary';

function log(...args) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [CEO]`, ...args);
  fs.appendFileSync(
    path.join(__dirname, 'steve.log'),
    `[${timestamp}] [CEO] ${args.join(' ')}\n`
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

function sendToSecretary(message) {
  const payload = JSON.stringify({
    type: message.type || 'status',
    status: message.status,
    summary: message.summary,
    knownIssues: message.knownIssues,
    reason: message.reason,
    recommendedAction: message.recommendedAction,
    question: message.question,
    taskId: message.taskId
  });
  mqCommand(`publish ${SECRETARY_QUEUE} '${payload}'`);
}

function dispatchToDev(task) {
  const payload = JSON.stringify({
    type: 'coding',
    task: task.task,
    project: task.project,
    projectPath: task.projectPath,
    context: task.context,
    priority: task.priority || 'normal',
    parentTaskId: task._id,
    returnTo: 'ceo'
  });
  mqCommand(`publish dev '${payload}'`);
  log('Dispatched to Dev:', task._id);
}

function dispatchToQA(task) {
  const payload = JSON.stringify({
    type: 'review',
    task: task.task,
    project: task.project,
    projectPath: task.projectPath,
    context: task.context,
    priority: task.priority || 'normal',
    parentTaskId: task._id,
    returnTo: 'ceo'
  });
  mqCommand(`publish qa '${payload}'`);
  log('Dispatched to QA:', task._id);
}

function dispatchToDesigner(task) {
  const payload = JSON.stringify({
    type: 'design',
    task: task.task,
    project: task.project,
    projectPath: task.projectPath,
    context: task.context,
    priority: task.priority || 'normal',
    parentTaskId: task._id,
    returnTo: 'ceo'
  });
  mqCommand(`publish designer '${payload}'`);
  log('Dispatched to Designer:', task._id);
}

function processTask(task) {
  log('Processing task:', task._id, '-', task.type || 'unknown');

  try {
    switch (task.type) {
      case 'demo':
      case 'feature': {
        // Plan and break down the task
        log('Planning phase for:', task.task);
        
        // For a demo/helloworld: Dev only
        if (task.type === 'demo' || task.task.toLowerCase().includes('helloworld') || task.task.toLowerCase().includes('hello world')) {
          log('Demo task - dispatching to Dev only');
          dispatchToDev(task);
          return { status: 'dispatched', message: 'Dispatched to Dev team' };
        }
        
        // For features: Dev + QA + Designer
        log('Feature task - dispatching to Dev, QA, and Designer');
        dispatchToDev(task);
        dispatchToQA(task);
        dispatchToDesigner(task);
        return { status: 'dispatched', message: 'Dispatched to Dev, QA, and Designer' };
      }

      case 'escalation': {
        log('Handling escalation:', task.task);
        // Diagnose the blocker and report back
        return { 
          status: 'blocked', 
          reason: 'Team hit a blocker and needs resolution',
          recommendedAction: 'Review the error details and re-assign' 
        };
      }

      case 'complete':
      case 'done': {
        // Task completed by a worker - aggregate and report
        log('Task completed by worker:', task._id);
        sendToSecretary({
          type: 'status',
          status: 'done',
          summary: task.summary || 'Task completed',
          knownIssues: task.knownIssues,
          taskId: task._id
        });
        return { status: 'reported' };
      }

      case 'progress': {
        log('Progress update:', task._id, '-', task.step);
        sendToSecretary({
          type: 'status', 
          status: 'progress',
          summary: task.step,
          taskId: task._id
        });
        return { status: 'reported' };
      }

      case 'blocked': {
        log('Worker blocked:', task._id, '-', task.reason);
        sendToSecretary({
          type: 'status',
          status: 'blocked',
          reason: task.reason,
          recommendedAction: task.recommendedAction,
          taskId: task._id
        });
        return { status: 'reported' };
      }

      case 'question': {
        log('Worker question:', task._id, '-', task.question);
        sendToSecretary({
          type: 'status',
          status: 'question',
          question: task.question,
          taskId: task._id
        });
        return { status: 'reported' };
      }

      default:
        log('Unknown task type, treating as pass-through');
        sendToSecretary({
          type: 'status',
          status: 'done',
          summary: task.task || 'Task processed',
          taskId: task._id
        });
        return { status: 'reported' };
    }
  } catch (error) {
    log('Error processing task:', error.message);
    return { 
      status: 'error', 
      reason: error.message,
      recommendedAction: 'Check CEO logs and retry'
    };
  }
}

async function main() {
  log('Steve Rogers (CEO) starting up...');
  log('Listening on queue:', QUEUE);

  // Ensure log file exists
  const logPath = path.join(__dirname, 'steve.log');
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '');
  }

  while (true) {
    try {
      // Check for tasks
      const result = mqCommand(`take ${QUEUE}`);
      
      if (!result) {
        log('No result from MQ, waiting...');
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      let data;
      try {
        data = JSON.parse(result);
      } catch (e) {
        log('Failed to parse MQ result:', result.substring(0, 200));
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      if (!data.task) {
        // No tasks in queue
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      const task = data.task;
      log('Received task:', task._id, 'type:', task.type);

      // Process the task
      const result2 = processTask(task);

      // Acknowledge completion
      mqCommand(`ack ${QUEUE}`);
      log('Acknowledged task:', task._id);

      // Short pause before next poll
      await new Promise(r => setTimeout(r, 1000));

    } catch (error) {
      log('Main loop error:', error.message);
      await new Promise(r => setTimeout(r, 10000));
    }
  }
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  log('Shutting down...');
  process.exit(0);
});

process.on('SIGTERM', () => {
  log('Shutting down...');
  process.exit(0);
});

main().catch(error => {
  log('Fatal error:', error.message);
  process.exit(1);
});
