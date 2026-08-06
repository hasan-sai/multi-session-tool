import { test } from "node:test";
import assert from "node:assert/strict";
import { linkSessions } from "./link";
import { Session } from "./session";

function session(over: Partial<Session>): Session {
  return {
    id: "x",
    harness: "codex",
    label: "x",
    startedAt: 0,
    status: "idle",
    lastActivityAt: 0,
    lastEventAt: 0,
    transports: [],
    messageCount: 0,
    meta: {},
    ...over,
  };
}

test("link: process session merges into matching transcript session", () => {
  const out = linkSessions([
    session({
      id: "log1",
      harness: "codex",
      cwd: "/p",
      transports: [{ type: "logfile", target: "/p/a.jsonl" }],
      meta: { turnComplete: false },
    }),
    session({
      id: "proc1",
      harness: "codex",
      cwd: "/p",
      transports: [{ type: "pty", target: "pid:42" }],
      status: "running",
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "log1");
  assert.deepEqual(
    out[0].transports.map((t) => t.type),
    ["logfile", "pty"]
  );
});

test("link: standalone process session is kept when no transcript exists", () => {
  const out = linkSessions([
    session({
      id: "proc1",
      harness: "codex",
      cwd: "/fresh",
      transports: [{ type: "pty", target: "pid:42" }],
      status: "idle",
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "proc1");
});

test("link: running tmux overrides idle transcript but not unread after completion", () => {
  const merged = linkSessions([
    session({
      id: "log1",
      harness: "opencode",
      cwd: "/p",
      status: "unread",
      transports: [{ type: "sqlite", target: "/db" }],
      meta: { turnComplete: true },
    }),
    session({
      id: "tmux1",
      harness: "opencode",
      cwd: "/p",
      status: "running",
      transports: [{ type: "tmux", target: "0:1.0" }],
    }),
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].status, "unread");

  const merged2 = linkSessions([
    session({
      id: "log2",
      harness: "codex",
      cwd: "/p",
      status: "idle",
      transports: [{ type: "logfile", target: "/p/a.jsonl" }],
      meta: { turnComplete: false },
    }),
    session({
      id: "tmux2",
      harness: "codex",
      cwd: "/p",
      status: "running",
      transports: [{ type: "tmux", target: "0:1.0" }],
    }),
  ]);
  assert.equal(merged2[0].status, "running");
});
