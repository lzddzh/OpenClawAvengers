---
name: playwright-qa
description: Playwright-based visual QA testing. Use when reviewing code changes visually, testing UI flows (registration, login, forms), capturing screenshots for review, checking for console errors, or verifying elements are visible and correct. QA agent uses this to validate Dev's work before approving.
---

# Playwright QA

Script: `~/.openclaw/skills/playwright-qa/scripts/visual-test.js`

Playwright: installed globally at `/opt/homebrew/lib/node_modules/playwright` (Chromium headless, v1.58.2)

Save screenshots to: `/Users/stark/.openclaw/agents/vision/workspace/qa-results/`

## Commands

```bash
# Full-page screenshot
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js screenshot <url> <output.png>

# Screenshot of a specific element
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js screenshot <url> <output.png> "<selector>"

# Run a multi-step UI flow, screenshot each step
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js flow <url> <flow.json> <outputDir/>

# Check element exists and is visible
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js check <url> "<selector>"

# Capture console errors/warnings
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js console <url>
```

## QA Workflow

When Dev sends a task to the `qa` queue:

1. **Console check first** — catch JS errors before visual review:
   ```bash
   node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js console http://localhost:5173
   ```

2. **Screenshot the changed pages** — open the app and capture affected screens.

3. **Run a flow** if the task involves a user journey (sign up, login, form submission).
   - Save flows to `~/my_projects/splitfree/qa/flows/`
   - See `references/flow-format.md` for the flow JSON schema

4. **Analyze screenshots visually** — you have native vision. Look for:
   - Layout breaks, overlapping elements
   - Missing text or images
   - Wrong colors, fonts, spacing
   - Unexpected error states

5. **Report pass or fail** via Redis MQ (see redis-mq skill).

## Starting the app for testing

```bash
# Dev server (if not already running)
cd ~/my_projects/splitfree && pnpm dev:web &
# Wait ~5s then test at http://localhost:5173
```

## Selectors quick reference

```
text=Sign Up          # by visible text
button[type=submit]   # by attribute
input[type=email]     # by input type
.class-name           # by CSS class
#element-id           # by ID
ion-button            # Ionic component
```

See `references/flow-format.md` for multi-step flow examples.
