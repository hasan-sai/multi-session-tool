#!/usr/bin/env node
const path = require("node:path");

const args = process.argv.slice(2);
const cmd = args[0];

if (cmd === "tui") {
  const mod = require(path.join(__dirname, "..", "dist", "tui", "index.js"));
  mod.run();
} else {
  const mod = require(path.join(__dirname, "..", "dist", "daemon", "index.js"));
  mod.run(args);
}
