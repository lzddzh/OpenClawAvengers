#!/usr/bin/env node
/**
 * visual-test.js — Playwright visual testing helper for QA agent
 *
 * Usage:
 *   visual-test.js screenshot <url> <output>           Full-page screenshot
 *   visual-test.js screenshot <url> <output> <selector> Element screenshot
 *   visual-test.js diff <baseline> <current> <output>  Visual diff (outputs diff image + score)
 *   visual-test.js flow <url> <flowFile> <outputDir>   Run a click flow and capture each step
 *   visual-test.js check <url> <selector>              Check element exists and is visible
 *   visual-test.js console <url>                       Capture console errors/warnings
 */

// Resolve playwright from global node_modules if not found locally
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = require('/opt/homebrew/lib/node_modules/playwright'));
}
const fs = require('fs');
const path = require('path');

const [,, cmd, ...args] = process.argv;

async function screenshot(url, outputPath, selector = null) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(1000); // let animations settle

    if (selector) {
      const el = await page.locator(selector).first();
      await el.screenshot({ path: outputPath });
      console.log(JSON.stringify({ ok: true, type: 'element', selector, output: outputPath }));
    } else {
      await page.screenshot({ path: outputPath, fullPage: true });
      console.log(JSON.stringify({ ok: true, type: 'fullpage', url, output: outputPath }));
    }
  } finally {
    await browser.close();
  }
}

async function flow(url, flowFile, outputDir) {
  const steps = JSON.parse(fs.readFileSync(flowFile, 'utf8'));
  fs.mkdirSync(outputDir, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  const results = [];

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stepOutput = path.join(outputDir, `step-${String(i + 1).padStart(2, '0')}-${step.name || step.action}.png`);

      try {
        if (step.action === 'click') {
          await page.locator(step.selector).first().click();
        } else if (step.action === 'fill') {
          await page.locator(step.selector).first().fill(step.value);
        } else if (step.action === 'wait') {
          await page.waitForTimeout(step.ms || 1000);
        } else if (step.action === 'waitForSelector') {
          await page.waitForSelector(step.selector, { timeout: step.timeout || 5000 });
        } else if (step.action === 'navigate') {
          await page.goto(step.url, { waitUntil: 'networkidle' });
        }

        await page.waitForTimeout(500);
        await page.screenshot({ path: stepOutput, fullPage: false });
        results.push({ step: i + 1, name: step.name || step.action, ok: true, output: stepOutput });
      } catch (err) {
        await page.screenshot({ path: stepOutput, fullPage: false });
        results.push({ step: i + 1, name: step.name || step.action, ok: false, error: err.message, output: stepOutput });
      }
    }
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify({ ok: true, steps: results }));
}

async function check(url, selector) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    const el = page.locator(selector).first();
    const visible = await el.isVisible().catch(() => false);
    const count = await page.locator(selector).count();
    console.log(JSON.stringify({ ok: true, selector, visible, count }));
  } finally {
    await browser.close();
  }
}

async function captureConsole(url) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const messages = [];

  page.on('console', msg => {
    if (['error', 'warning', 'warn'].includes(msg.type())) {
      messages.push({ type: msg.type(), text: msg.text() });
    }
  });
  page.on('pageerror', err => {
    messages.push({ type: 'pageerror', text: err.message });
  });

  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(2000);
    console.log(JSON.stringify({ ok: true, url, messages }));
  } finally {
    await browser.close();
  }
}

async function main() {
  if (!cmd) {
    console.error('Usage: visual-test.js <screenshot|flow|check|console> [args...]');
    process.exit(1);
  }

  try {
    if (cmd === 'screenshot') {
      const [url, output, selector] = args;
      if (!url || !output) { console.error('Usage: visual-test.js screenshot <url> <output> [selector]'); process.exit(1); }
      await screenshot(url, output, selector);
    } else if (cmd === 'flow') {
      const [url, flowFile, outputDir] = args;
      if (!url || !flowFile || !outputDir) { console.error('Usage: visual-test.js flow <url> <flowFile> <outputDir>'); process.exit(1); }
      await flow(url, flowFile, outputDir);
    } else if (cmd === 'check') {
      const [url, selector] = args;
      if (!url || !selector) { console.error('Usage: visual-test.js check <url> <selector>'); process.exit(1); }
      await check(url, selector);
    } else if (cmd === 'console') {
      const [url] = args;
      if (!url) { console.error('Usage: visual-test.js console <url>'); process.exit(1); }
      await captureConsole(url);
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
