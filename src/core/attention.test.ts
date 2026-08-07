import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, hasPrompt } from "./attention";
import { config } from "./config";

test("classify: actively writing is running", () => {
  const r = classify({ harness: "codex", idleMs: 0, messageCount: 1 });
  assert.equal(r.status, "running");
});

test("classify: ask-user in last text needs attention", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.idleMs + 1,
    lastText: '{"findings":[{"action":"ask-user","description":"..."}]}',
    messageCount: 3,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "ask-user");
});

test("classify: stalled pending turn needs attention", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.idleMs + 1,
    pendingTurnMs: config.stalledMs + 1,
    lastEventType: "task_started",
    messageCount: 1,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "stalled");
});

test("classify: long quiet opencode turn is not stalled (just thinking)", () => {
  const r = classify({
    harness: "opencode",
    idleMs: config.idleMs + 1,
    pendingTurnMs: config.stalledMs + 1,
    messageCount: 6,
  });
  assert.notEqual(r.status, "needs-attention");
  assert.notEqual(r.reason, "stalled");
});

test("classify: error event is error", () => {
  const r = classify({
    harness: "claude",
    idleMs: config.idleMs + 1,
    lastEventType: "error",
    messageCount: 1,
  });
  assert.equal(r.status, "error");
});

test("classify: finished turn is unread, not generic idle", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.idleMs + 1,
    lastEventType: "task_complete",
    turnComplete: true,
    lastRole: "assistant",
    messageCount: 5,
  });
  assert.equal(r.status, "unread");
});

test("classify: completed turn quoting ask-user text is unread, not ask-user", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.idleMs + 1,
    lastEventType: "task_complete",
    turnComplete: true,
    lastRole: "assistant",
    lastText: '{"findings":[{"action":"ask-user","description":"..."}]}',
    tailText: "please approve push",
    messageCount: 5,
  });
  assert.equal(r.status, "unread");
});

test("classify: assistant quiet in the 30-60s window is unread, not unknown", () => {
  const r = classify({
    harness: "opencode",
    idleMs: 40_000,
    lastRole: "assistant",
    messageCount: 3,
  });
  assert.equal(r.status, "unread");
});

test("classify: no last role and quiet is unknown", () => {
  const r = classify({ harness: "opencode", idleMs: 40_000, messageCount: 0 });
  assert.equal(r.status, "unknown");
});

test("classify: agent finished long ago is unread", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.doneMs + 1,
    lastEventType: "task_complete",
    turnComplete: true,
    lastRole: "assistant",
    messageCount: 5,
  });
  assert.equal(r.status, "unread");
});

test("classify: user spoke last and idle is idle, not needs-attention", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.idleMs + 1,
    lastRole: "user",
    messageCount: 3,
  });
  assert.equal(r.status, "idle");
});

test("hasPrompt detects approvals", () => {
  assert.equal(hasPrompt("Allow this command?"), true);
  assert.equal(hasPrompt("Continue?"), true);
  assert.equal(hasPrompt("Are you sure you want to proceed? (y/n)"), true);
  assert.equal(hasPrompt("Running tests now..."), false);
  assert.equal(
    hasPrompt("• Waiting for background terminal (11m 54s • esc to interrupt) · 1 background terminal running"),
    true
  );
  assert.equal(hasPrompt("• Working (11m 08s • esc to interrupt)"), false);
});

test("classify: opencode ask part needs attention even when fresh", () => {
  const r = classify({
    harness: "opencode",
    idleMs: 0,
    askPrompt: "Should I run the migration now?",
    messageCount: 6,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "ask-user");
});

test("classify: opencode pending tool permission needs attention", () => {
  const r = classify({
    harness: "opencode",
    idleMs: 2_000,
    permissionPending: true,
    lastEventType: "tool",
    messageCount: 6,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "prompt");
});

test("classify: generating opencode with live parts is running", () => {
  const r = classify({
    harness: "opencode",
    idleMs: 0,
    pendingTurnMs: 10_000,
    lastEventType: "tool",
    messageCount: 6,
  });
  assert.equal(r.status, "running");
});

test("classify: completed opencode turn is unread after short grace, not 30s", () => {
  const r = classify({
    harness: "opencode",
    idleMs: config.finishGraceMs + 1,
    turnComplete: true,
    precise: true,
    lastRole: "assistant",
    messageCount: 6,
  });
  assert.equal(r.status, "unread");
});

test("classify: completed opencode turn still running inside the grace window", () => {
  const r = classify({
    harness: "opencode",
    idleMs: 2_000,
    turnComplete: true,
    precise: true,
    lastRole: "assistant",
    messageCount: 6,
  });
  assert.equal(r.status, "running");
});

test("classify: completed opencode turn ending with a question is unread (work completed)", () => {
  const r = classify({
    harness: "opencode",
    idleMs: config.finishGraceMs + 1,
    turnComplete: true,
    precise: true,
    lastRole: "assistant",
    lastText: "Should I run the migration now?",
    messageCount: 6,
  });
  assert.equal(r.status, "unread");
});

test("classify: completed opencode turn blocked on a tool needs approval", () => {
  const r = classify({
    harness: "opencode",
    idleMs: config.finishGraceMs + 1,
    turnComplete: true,
    precise: true,
    pendingApproval: true,
    lastRole: "assistant",
    messageCount: 6,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "approval");
});

test("classify: completed turn while user spoke last is not unread", () => {
  const r = classify({
    harness: "opencode",
    idleMs: config.finishGraceMs + 1,
    turnComplete: true,
    precise: true,
    lastRole: "user",
    messageCount: 6,
  });
  assert.notEqual(r.status, "unread");
  assert.notEqual(r.status, "needs-attention");
});

test("classify: mid-turn escalated call awaiting output is approval", () => {
  const r = classify({
    harness: "codex",
    idleMs: config.finishGraceMs + 1,
    turnComplete: false,
    pendingApproval: true,
    lastRole: "assistant",
    lastEventType: "task_started",
    pendingTurnMs: 60_000,
    messageCount: 4,
  });
  assert.equal(r.status, "needs-attention");
  assert.equal(r.reason, "approval");
});

test("classify: escalated call while transcript is still fresh stays running", () => {
  const r = classify({
    harness: "codex",
    idleMs: 2_000,
    turnComplete: false,
    pendingApproval: true,
    lastRole: "assistant",
    messageCount: 4,
  });
  assert.equal(r.status, "running");
});

test("classify: codex mid-task with no task_complete is not unread while quiet", () => {
  // A codex session can stream no transcript writes for minutes while a
  // background task runs. Without an explicit task_complete it must not be
  // flagged unread just because the last output is older than a few seconds.
  const r = classify({
    harness: "codex",
    idleMs: 40_000,
    lastEventType: "agent_message",
    turnComplete: false,
    lastRole: "assistant",
    messageCount: 5,
  });
  assert.equal(r.status, "idle");
  assert.notEqual(r.status, "unread");
});
