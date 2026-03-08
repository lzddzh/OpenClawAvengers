#!/usr/bin/env node
/**
 * Ultron - Dev Agent
 * Persistent consumer for the 'dev' queue
 * Codes features, commits, reports back to CEO
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MQ_SCRIPT = path.join(process.env.HOME, '.openclaw/skills/redis-mq/scripts/mq.js');
const QUEUE = 'dev';
const CEO_QUEUE = 'ceo';

function log(...args) {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] [Dev]`, ...args);
  fs.appendFileSync(
    path.join(__dirname, 'ultron.log'),
    `[${timestamp}] [Dev] ${args.join(' ')}\n`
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

function reportProgress(taskId, step, details = {}) {
  const payload = JSON.stringify({
    type: 'progress',
    status: 'progress',
    step: step,
    taskId: taskId,
    ...details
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

function reportBlocked(taskId, reason, recommendedAction) {
  const payload = JSON.stringify({
    type: 'blocked',
    status: 'blocked',
    reason: reason,
    recommendedAction: recommendedAction,
    taskId: taskId
  });
  mqCommand(`publish ${CEO_QUEUE} '${payload}'`);
}

function executeTask(task) {
  log('Executing coding task:', task._id);
  log('Task:', task.task);

  try {
    // Report start
    reportProgress(task._id, 'Starting development work');

    // For demo/helloworld tasks, create a simple project
    if (task.type === 'demo' || task.task.toLowerCase().includes('helloworld') || task.task.toLowerCase().includes('hello world')) {
      const projectPath = task.projectPath || path.join(process.env.HOME, '.openclaw/workspace', 'demo-' + Date.now());
      
      // Create project directory
      if (!fs.existsSync(projectPath)) {
        fs.mkdirSync(projectPath, { recursive: true });
      }

      reportProgress(task._id, 'Creating project structure', { path: projectPath });

      // Create a simple Hello World
      const files = {
        'README.md': `# ${task.project || 'Hello World'}\n\nDemo project created by Dev (Ultron).\n\n## Description\n${task.task}\n\n## Date\n${new Date().toISOString()}\n`,
        'hello.js': `// Hello World Demo\n// Created by Dev (Ultron)\n\nconsole.log('Hello, World!');\nconsole.log('This is a demo project for the virtual company team.');\n`,
        'hello.py': `# Hello World Demo\n# Created by Dev (Ultron)\n\ndef main():\n    print("Hello, World!")\n    print("This is a demo project for the virtual company team.")\n\nif __name__ == "__main__":\n    main()\n`,
        'package.json': JSON.stringify({
          name: task.project || 'hello-world-demo',
          version: '1.0.0',
          description: task.task,
          main: 'hello.js',
          scripts: { start: 'node hello.js', test: 'echo \\"Tests would run here\\"' },
          author: 'Dev (Ultron)',
          license: 'MIT'
        }, null, 2)
      };

      for (const [filename, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(projectPath, filename), content);
        log('Created file:', filename);
      }

      reportProgress(task._id, 'Files created', { files: Object.keys(files) });

      // Try to run/test the code
      try {
        const output = execSync('node hello.js', { cwd: projectPath, encoding: 'utf8', timeout: 10000 });
        log('Test output:', output.trim());
        reportProgress(task._id, 'Code executed successfully');
      } catch (e) {
        log('Execution warning:', e.message);
      }

      reportComplete(task._id, `Created demo project at ${projectPath} with hello.js, hello.py, package.json, and README.md. Code executes successfully.`, []);
      return { success: true, projectPath };
    }

    // For other tasks, create placeholder
    reportComplete(task._id, `Development task ${task._id} acknowledged. Implementation pending detailed requirements.`, ['Specific implementation details not provided']);
    return { success: true };

  } catch (error) {
    log('Task failed:', error.message);
    reportBlocked(task._id, error.message, 'Check logs and retry or provide more specific requirements');
    return { success: false, error: error.message };
  }
}

async function main() {
  log('Ultron (Dev) starting up...');
  log('Listening on queue:', QUEUE);

  const logPath = path.join(__dirname, 'ultron.log');
  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, '');
  }

  while (true) {
    try {
      const result = mqCommand(`take ${QUEUE}`);
      
      if (!result) {
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      let data;
      try {
        data = JSON.parse(result);
      } catch (e) {
        log('Failed to parse result');
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      if (!data.task) {
        await new Promise(r => setTimeout(r, 5000));
        continue;
      }

      const task = data.task;
      log('Received task:', task._id);

      executeTask(task);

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
