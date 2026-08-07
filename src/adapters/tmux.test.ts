import { test } from "node:test";
import assert from "node:assert/strict";
import { tmuxStatus } from "./tmux.js";

test("tmux: codex waiting marker flags prompt regardless of idle time", () => {
  const r = tmuxStatus(false, 0, "• Waiting for background terminal (12s • esc to interrupt)");
  assert.deepEqual(r, { status: "needs-attention", reason: "prompt", working: false });
});

test("tmux: permission dialog text in the pane is not treated as a prompt", () => {
  const quoted = `  ┃  △ Permission required
  ┃    ← Access external directory /etc
  ┃   Allow once   Allow always   Reject`;
  const r = tmuxStatus(false, 600_000, quoted);
  assert.equal(r.status, "idle");
});

test("tmux: freshly active pane is running", () => {
  const r = tmuxStatus(false, 100, "running output");
  assert.deepEqual(r, { status: "running", working: false });
});

test("tmux: long-idle working marker keeps session running", () => {
  const r = tmuxStatus(false, 600_000, "• Working (12m • esc to interrupt)");
  assert.deepEqual(r, { status: "running", working: true });
});

test("tmux: dead pane is unread", () => {
  const r = tmuxStatus(true, 0, "anything");
  assert.deepEqual(r, { status: "unread", working: false });
});
