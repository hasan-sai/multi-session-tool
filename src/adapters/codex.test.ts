import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ts = (): number => Date.now();

async function pollCodex(dir: string) {
  process.env.CODEX_SESSIONS_DIR = dir;
  for (const key of Object.keys(require.cache)) {
    if (key.includes("core/config") || key.includes("adapters/codex")) {
      delete require.cache[key];
    }
  }
  const { CodexAdapter } = await import("./codex");
  return new CodexAdapter();
}

test("codex adapter flags an escalated tool call awaiting output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mst-codex-"));
  const file = join(
    dir,
    "rollout-2026-08-05T12-00-00-00000000-0000-4000-8000-000000000000.jsonl"
  );
  writeFileSync(
    file,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { session_id: "019fd0e3-ae23-70a2-a1d0-22f2b7313190", cwd: "/tmp/proj", timestamp: ts() },
      }),
      JSON.stringify({ type: "event_msg", payload: { type: "task_started", timestamp: ts() } }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "call_escalated",
          name: "exec",
          input: { sandbox_permissions: "require_escalated", command: "ls" },
          timestamp: ts(),
        },
      }),
    ].join("\n") + "\n"
  );
  utimesSync(file, new Date(ts() - 30_000), new Date(ts() - 30_000));

  const adapter = await pollCodex(dir);
  const { sessions } = await adapter.poll();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].meta.pendingApproval, true);
  assert.equal(sessions[0].status, "needs-attention");
  assert.equal(sessions[0].attentionReason, "approval");
});

test("codex adapter clears approval once the output is written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mst-codex-"));
  const file = join(
    dir,
    "rollout-2026-08-05T12-00-00-00000000-0000-4000-8000-000000000000.jsonl"
  );
  writeFileSync(
    file,
    [
      JSON.stringify({
        type: "session_meta",
        payload: { session_id: "019fd0e3-ae23-70a2-a1d0-22f2b7313190", cwd: "/tmp/proj", timestamp: ts() },
      }),
      JSON.stringify({ type: "event_msg", payload: { type: "task_started", timestamp: ts() } }),
      JSON.stringify({
        type: "response_item",
        payload: {
          type: "custom_tool_call",
          call_id: "call_escalated",
          name: "exec",
          input: { sandbox_permissions: "require_escalated", command: "ls" },
          timestamp: ts(),
        },
      }),
      JSON.stringify({
        type: "response_item",
        payload: { type: "custom_tool_call_output", call_id: "call_escalated", output: "ok", timestamp: ts() },
      }),
      JSON.stringify({
        type: "response_item",
        payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "done" }], timestamp: ts() },
      }),
      JSON.stringify({ type: "event_msg", payload: { type: "task_complete", timestamp: ts() } }),
    ].join("\n") + "\n"
  );
  utimesSync(file, new Date(ts() - 30_000), new Date(ts() - 30_000));

  const adapter = await pollCodex(dir);
  const { sessions } = await adapter.poll();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].meta.pendingApproval, false);
  assert.equal(sessions[0].status, "unread");
});
