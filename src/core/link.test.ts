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

test("link: live surface attaches to the newest transcript only", () => {
  const out = linkSessions([
    session({
      id: "old",
      harness: "codex",
      cwd: "/p",
      startedAt: 1000,
      status: "unread",
      lastActivityAt: 1000,
      transports: [{ type: "logfile", target: "/p/old.jsonl" }],
      meta: { turnComplete: true },
    }),
    session({
      id: "new",
      harness: "codex",
      cwd: "/p",
      startedAt: 5000,
      status: "idle",
      lastActivityAt: 5000,
      transports: [{ type: "logfile", target: "/p/new.jsonl" }],
      meta: { turnComplete: false },
    }),
    session({
      id: "tmux1",
      harness: "codex",
      cwd: "/p",
      startedAt: 0,
      status: "running",
      lastActivityAt: 9000,
      transports: [{ type: "tmux", target: "0:4.0" }],
      meta: {},
    }),
  ]);
  assert.equal(out.length, 2);
  const host = out.find((s) => s.id === "new");
  const stale = out.find((s) => s.id === "old");
  assert.ok(host && stale);
  // The live pane merges into the newest transcript only.
  assert.deepEqual(host.transports.map((t) => t.type), ["logfile", "tmux"]);
  assert.deepEqual(stale.transports.map((t) => t.type), ["logfile"]);
  assert.equal(host.status, "running");
  assert.equal(stale.status, "unread");
  // The stale transcript keeps its own (old) lastActivityAt so applySeen's
  // "seen" marker sticks and it can be cleaned up as stale.
  assert.equal(stale.lastActivityAt, 1000);
});

test("link: running surface does not override a transcript needs-attention heuristic", () => {
  // A heuristic needs-attention (e.g. opencode approval) comes from the
  // transcript; the pane's own prompt detection is the authority for "waiting
  // on the user", so a merely-recently-active pane must not mask it.
  const out = linkSessions([
    session({
      id: "log1",
      harness: "opencode",
      cwd: "/p",
      startedAt: 100,
      status: "needs-attention",
      attentionReason: "approval",
      transports: [{ type: "sqlite", target: "/db" }],
      meta: { turnComplete: false },
    }),
    session({
      id: "tmux1",
      harness: "opencode",
      cwd: "/p",
      startedAt: 0,
      status: "running",
      lastActivityAt: 9000,
      transports: [{ type: "tmux", target: "0:0.0" }],
      meta: {},
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, "needs-attention");
  assert.equal(out[0].attentionReason, "approval");
});

test("link: working-marker pane overrides a transcript approval heuristic", () => {
  // The pane's "Working/Running" marker proves the harness is mid-work — it is
  // never drawn at the same time as an approval prompt — so a stale escalated
  // call in the transcript must not keep the session flagged needs-attention.
  const out = linkSessions([
    session({
      id: "log1",
      harness: "codex",
      cwd: "/p",
      startedAt: 100,
      status: "needs-attention",
      attentionReason: "approval",
      transports: [{ type: "logfile", target: "/p/a.jsonl" }],
      meta: { turnComplete: false, pendingApproval: true },
    }),
    session({
      id: "tmux1",
      harness: "codex",
      cwd: "/p",
      startedAt: 0,
      status: "running",
      lastActivityAt: 9000,
      transports: [{ type: "tmux", target: "0:4.0" }],
      meta: { working: true },
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].status, "running");
  assert.equal(out[0].attentionReason, undefined);
});

test("link: surface session merges by transcript id when cwd differs", () => {
  const out = linkSessions([
    session({
      id: "019fd0e3-ae23-70a2-a1d0-22f2b7313190",
      harness: "codex",
      cwd: "/home/skylab/Documents/manage-session-tool",
      transports: [{ type: "logfile", target: "/x/a.jsonl" }],
      meta: { turnComplete: false },
    }),
    session({
      id: "tmux1",
      harness: "codex",
      cwd: "/home/skylab/Documents",
      transports: [{ type: "tmux", target: "0:0.0" }],
      status: "running",
      meta: { linkedId: "019fd0e3-ae23-70a2-a1d0-22f2b7313190" },
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "019fd0e3-ae23-70a2-a1d0-22f2b7313190");
  assert.deepEqual(out[0].transports.map((t) => t.type), ["logfile", "tmux"]);
});

test("link: unmatched linked id falls back to cwd-based merge", () => {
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
      meta: { linkedId: "unknown-session-id" },
    }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, "log1");
  assert.deepEqual(out[0].transports.map((t) => t.type), ["logfile", "pty"]);
});

test("link: duplicate-looking project labels are disambiguated", () => {
  const out = linkSessions([
    session({
      id: "a",
      harness: "codex",
      label: "project",
      cwd: "/p",
      startedAt: new Date("2026-07-31T06:39:10Z").getTime(),
      transports: [{ type: "logfile", target: "/p/a.jsonl" }],
    }),
    session({
      id: "b",
      harness: "codex",
      label: "project",
      cwd: "/p",
      startedAt: new Date("2026-08-06T10:54:41Z").getTime(),
      transports: [{ type: "logfile", target: "/p/b.jsonl" }],
    }),
  ]);
  const a = out.find((s) => s.id === "a");
  const b = out.find((s) => s.id === "b");
  assert.ok(a && b);
  assert.match(a.label, /· 07-31/);
  assert.match(b.label, /· 08-06/);
  assert.notEqual(a.label, b.label);
});
