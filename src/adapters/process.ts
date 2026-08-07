import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { isExcludedCwd } from "../core/config";
import { Session } from "../core/session";
import { Adapter, AdapterResult } from "./adapter";
import { projectLabel, sessionIdFromCmdline } from "./base";

export interface LiveProcess {
  harness: Session["harness"];
  cwd?: string;
  pid: number;
  state: string;
  startedAt?: number;
  sessionId?: string;
}

const COMM_HARNESS: Record<string, Session["harness"]> = {
  codex: "codex",
  claude: "claude",
  "claude-code": "claude",
  opencode: "opencode",
};

export function scanLiveHarnesses(): LiveProcess[] {
  const out: LiveProcess[] = [];
  try {
    const boot = bootTimeMs();
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      if (!isActive(entry)) continue;
      const harness = harnessOfPid(entry);
      if (!harness) continue;
      if (isBackgroundServer(entry)) continue;
      const pid = Number(entry);
      out.push({
        harness,
        cwd: readCwd(pid),
        sessionId: sessionIdFromCmdline(harness, readCmdline(entry)),
        pid,
        state: stateOf(pid),
        startedAt: startTimeMs(pid, boot),
      });
    }
  } catch {
    // /proc unavailable (non-linux): no live process signal
  }
  return out;
}

// Normal-terminal harnesses have no transcript until the first turn flushes, so
// they are only visible through the process table. Synthesize one session per
// live process; sibling wrapper/binary processes (e.g. the codex node shim and
// the codex binary) collapse to the one whose comm matches the harness name.
export class ProcessAdapter implements Adapter {
  readonly name = "process";
  readonly harness = "generic" as const;

  async poll(): Promise<AdapterResult> {
    const now = Date.now();
    const byKey = new Map<string, LiveProcess[]>();

    for (const p of scanLiveHarnesses()) {
      if (!p.cwd) continue;
      if (isExcludedCwd(p.cwd)) continue;
      const key = `${p.harness}\u0000${p.cwd}`;
      const list = byKey.get(key) ?? [];
      list.push(p);
      byKey.set(key, list);
    }

    const sessions: Session[] = [];
    for (const [, procs] of byKey) {
      // Prefer the real harness binary over its node shim so the pty transport
      // points at a process that survives (and is findable) on its own.
      const pick =
        procs.find((p) => readComm(p.pid) === p.harness) ??
        procs[0];
      const startedAt = pick.startedAt ?? now;
      const running = pick.state === "R" || pick.state === "D";
      sessions.push({
        id: `proc:${pick.harness}:${pick.pid}`,
        harness: pick.harness,
        label: projectLabel(pick.cwd) ?? `${pick.harness} process`,
        cwd: pick.cwd,
        startedAt,
        status: running ? "running" : "idle",
        lastActivityAt: startedAt,
        lastEventAt: startedAt,
        transports: [{ type: "pty", target: `pid:${pick.pid}` }],
        messageCount: 0,
        meta: { procPid: pick.pid, state: pick.state, liveOnly: true, linkedId: pick.sessionId },
      });
    }

    return { sessions };
  }
}

function isActive(pid: string): boolean {
  const state = stateOf(Number(pid));
  return state === "R" || state === "S" || state === "D";
}

// VS Code's ChatGPT extension runs a long-lived `codex app-server`, and MCP
// hosts run `codex/claude ... serve` — background servers, not interactive
// agent sessions. Skip those so they never surface as sessions.
export function isBackgroundServerCmdline(cmdline: string): boolean {
  return /(^|\s)(app-server|serve)(\s|$)/.test(cmdline);
}

function isBackgroundServer(pid: string): boolean {
  return isBackgroundServerCmdline(readCmdline(pid));
}

function stateOf(pid: number | string): string {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
  } catch {
    return "";
  }
}

function harnessOfPid(pid: string): Session["harness"] | undefined {
  const comm = readComm(pid);
  if (!comm) return undefined;
  const direct = COMM_HARNESS[comm];
  if (direct) return direct;
  if (comm === "node" || comm.startsWith("node-") || comm === "nodejs" || comm === "bun") {
    const cl = readCmdline(pid).toLowerCase();
    if (cl.includes("mst")) return undefined;
    if (cl.includes("opencode")) return "opencode";
    if (cl.includes("claude")) return "claude";
    if (cl.includes("codex")) return "codex";
  }
  return undefined;
}

function readComm(pid: number | string): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
  } catch {
    return undefined;
  }
}

function readCmdline(pid: string): string {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8")
      .split("\0")
      .join(" ");
  } catch {
    return "";
  }
}

function readCwd(pid: number): string | undefined {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}

function bootTimeMs(): number {
  try {
    const btime = /^btime\s+(\d+)/m.exec(readFileSync("/proc/stat", "utf8"));
    return btime ? Number(btime[1]) * 1000 : 0;
  } catch {
    return 0;
  }
}

function startTimeMs(pid: number, bootMs: number): number | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    const startTicks = Number(fields[19]);
    if (!Number.isFinite(startTicks)) return undefined;
    const hz = Number(process.env.MST_CLK_TCK) || 100;
    return bootMs + (startTicks / hz) * 1000;
  } catch {
    return undefined;
  }
}
