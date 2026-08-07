import { test } from "node:test";
import assert from "node:assert/strict";
import { isTerminalComm } from "./focus.js";

test("focus: recognizes gnome-terminal in all truncation forms", () => {
  assert.equal(isTerminalComm("gnome-terminal-server"), true);
  assert.equal(isTerminalComm("gnome-terminal-"), true);
  assert.equal(isTerminalComm("gnome-terminal"), true);
  assert.equal(isTerminalComm("gnome-terminal."), true);
  assert.equal(isTerminalComm("xfce4-terminal"), true);
  assert.equal(isTerminalComm("kitty"), true);
});

test("focus: rejects unrelated processes", () => {
  assert.equal(isTerminalComm("bash"), false);
  assert.equal(isTerminalComm("codex"), false);
  assert.equal(isTerminalComm("node"), false);
  assert.equal(isTerminalComm("gnome-shell"), false);
});
