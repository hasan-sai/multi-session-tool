#!/usr/bin/env node
// Bridge between harness hooks and the mst daemon.
// Invoked by codex/claude hooks; reads the hook input JSON on stdin and
// POSTs a status event to the local daemon. Must never block the agent.

const PORT = Number(process.env.MST_PORT ?? 37890);
const DAEMON_URL =
  process.env.MST_DAEMON_URL ?? `http://127.0.0.1:${PORT}/api/events`;

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.on("data", (c: Buffer) => {
      data += c.toString("utf8");
    });
    process.stdin.on("end", () => resolve(data));
    setTimeout(() => resolve(data), 500);
  });
}

async function main(): Promise<void> {
  const [harness, event] = process.argv.slice(2);
  const raw = await readStdin();
  let input: Record<string, unknown> = {};
  try {
    input = JSON.parse(raw);
  } catch {
    // no input: nothing to report
  }

  const sessionId =
    (input["session_id"] as string) ??
    (input["sessionId"] as string) ??
    (input["sessionID"] as string);
  const cwd =
    (input["cwd"] as string) ?? (input["directory"] as string);

  const payload: Record<string, unknown> = {
    harness,
    event,
    sessionId,
    cwd,
    reason:
      event === "notification"
        ? "notification"
        : event === "post-tool-use"
          ? "tool-failed"
          : undefined,
  };

  try {
    const res = await fetch(DAEMON_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(1500),
    });
    void res;
  } catch {
    // daemon not running: silently ignore, never block the agent
  }
}

void main().then(() => process.exit(0));
