#!/usr/bin/env node
/**
 * set-model.js — Switch agent model(s) in openclaw.json
 *
 * Commands:
 *   all <model>           Set all agents + default to the given model
 *   agent <id> <model>    Set a single agent's model
 *   list                  Show current model assignments
 *
 * Model aliases (case-insensitive):
 *   kimi   → deepinfra/moonshotai/Kimi-K2.5
 *   mimax  → deepinfra/MiniMaxAI/MiniMax-M2.5
 *
 * Examples:
 *   node set-model.js all kimi
 *   node set-model.js all mimax
 *   node set-model.js agent ultron mimax
 *   node set-model.js list
 */

import { readFileSync, writeFileSync, copyFileSync } from "node:fs";
import { resolve } from "node:path";

const CONFIG_PATH = resolve(new URL("../openclaw.json", import.meta.url).pathname);

const ALIASES = {
  kimi:  "deepinfra/moonshotai/Kimi-K2.5",
  mimax: "deepinfra/MiniMaxAI/MiniMax-M2.5",
};

const RED  = "\x1b[31m";
const GRN  = "\x1b[32m";
const YLW  = "\x1b[33m";
const CYN  = "\x1b[36m";
const DIM  = "\x1b[2m";
const RST  = "\x1b[0m";

function ok(msg)   { console.log(`${GRN}✓${RST} ${msg}`); }
function info(msg) { console.log(`${YLW}→${RST} ${msg}`); }
function err(msg)  { console.error(`${RED}✗${RST} ${msg}`); }
function dim(msg)  { console.log(`${DIM}${msg}${RST}`); }

function resolveModel(input, cfg) {
  const lower = input.toLowerCase();
  // 1. Short aliases
  if (ALIASES[lower]) return ALIASES[lower];
  // 2. Partial match against known models in config (case-insensitive)
  const allModels = Object.values(cfg?.models?.providers ?? {})
    .flatMap(p => (p.models ?? []).map(m => ({ provider: Object.keys(cfg.models.providers).find(k => cfg.models.providers[k] === p), id: m.id })));
  const match = allModels.find(m => m.id.toLowerCase().includes(lower));
  if (match) return `${match.provider}/${match.id}`;
  // 3. Accept full provider/model format as-is
  return input;
}

function readConfig() {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
}

function writeConfig(cfg) {
  // Backup before writing
  copyFileSync(CONFIG_PATH, CONFIG_PATH + ".bak");
  writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

function cmdList(cfg) {
  const defaults = cfg.agents?.defaults?.model?.primary ?? "(none)";
  console.log(`\n${CYN}Agent model assignments${RST}`);
  console.log("─".repeat(44));
  console.log(`  ${"default".padEnd(12)} ${DIM}${defaults}${RST}`);
  for (const agent of cfg.agents?.list ?? []) {
    const model = agent.model ?? `${DIM}(inherits default)${RST}`;
    const label = (agent.identity?.name ?? agent.id).padEnd(12);
    console.log(`  ${label} ${model}`);
  }
  console.log();
}

function cmdAll(cfg, modelInput) {
  const model = resolveModel(modelInput, cfg);
  info(`Setting ALL agents to: ${CYN}${model}${RST}`);

  cfg.agents.defaults.model.primary = model;
  ok(`defaults.model.primary → ${model}`);

  for (const agent of cfg.agents?.list ?? []) {
    if ("model" in agent) {
      agent.model = model;
      ok(`${(agent.identity?.name ?? agent.id).padEnd(12)} → ${model}`);
    }
  }
}

function cmdAgent(cfg, agentId, modelInput) {
  const model = resolveModel(modelInput, cfg);
  const agent = cfg.agents?.list?.find(a => a.id === agentId || a.name === agentId);
  if (!agent) {
    err(`Agent not found: ${agentId}`);
    err(`Known agents: ${cfg.agents.list.map(a => a.id).join(", ")}`);
    process.exit(1);
  }
  agent.model = model;
  ok(`${(agent.identity?.name ?? agent.id)} → ${CYN}${model}${RST}`);
}

function usage() {
  console.log(`
${CYN}set-model.js${RST} — Switch agent model(s) in openclaw.json

Usage:
  node set-model.js all <model>
  node set-model.js agent <id> <model>
  node set-model.js list

Model aliases:
  kimi   → ${ALIASES.kimi}
  mimax  → ${ALIASES.mimax}

Examples:
  node set-model.js all kimi
  node set-model.js all mimax
  node set-model.js agent ultron mimax
  node set-model.js list
`);
  process.exit(1);
}

const [,, cmd, ...args] = process.argv;

if (!cmd) usage();

const cfg = readConfig();

if (cmd === "list") {
  cmdList(cfg);
  process.exit(0);
}

if (cmd === "all") {
  const [model] = args;
  if (!model) usage();
  cmdAll(cfg, model);
  writeConfig(cfg);
  dim(`  (backed up to openclaw.json.bak)`);
  console.log(`\n${GRN}Done.${RST} Restart OpenClaw for changes to take effect.\n`);
  process.exit(0);
}

if (cmd === "agent") {
  const [agentId, model] = args;
  if (!agentId || !model) usage();
  cmdAgent(cfg, agentId, model);
  writeConfig(cfg);
  dim(`  (backed up to openclaw.json.bak)`);
  console.log(`\n${GRN}Done.${RST} Restart OpenClaw for changes to take effect.\n`);
  process.exit(0);
}

usage();
