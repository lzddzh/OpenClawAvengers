# Flow File Format

A flow is a JSON array of steps saved as a `.json` file. Each step has an `action` and optional fields.

## Actions

| Action | Fields | Description |
|---|---|---|
| `click` | `selector` | Click an element |
| `fill` | `selector`, `value` | Type into an input |
| `wait` | `ms` | Wait N milliseconds |
| `waitForSelector` | `selector`, `timeout?` | Wait for element to appear |
| `navigate` | `url` | Go to a URL |

All steps support an optional `name` field for labelling the screenshot.

## Example: Registration funnel

```json
[
  { "action": "navigate", "url": "http://localhost:5173", "name": "landing" },
  { "action": "waitForSelector", "selector": "text=Sign Up" },
  { "action": "click", "selector": "text=Sign Up", "name": "click-signup" },
  { "action": "waitForSelector", "selector": "input[type=email]" },
  { "action": "fill", "selector": "input[type=email]", "value": "test@example.com", "name": "fill-email" },
  { "action": "fill", "selector": "input[type=password]", "value": "TestPass123!", "name": "fill-password" },
  { "action": "click", "selector": "button[type=submit]", "name": "submit" },
  { "action": "wait", "ms": 2000, "name": "after-submit" }
]
```

## Running a flow

```bash
node ~/.openclaw/skills/playwright-qa/scripts/visual-test.js \
  flow http://localhost:5173 ~/my_projects/splitfree/qa/flows/signup.json \
  /Users/stark/.openclaw/agents/vision/workspace/qa-results/signup/
```

Output: one screenshot per step + JSON result with pass/fail per step.
