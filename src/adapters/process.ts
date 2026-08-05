import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { Session } from "../core/session";

export interface LiveProcess {
  harness: Session["harness"];
  cwd?: string;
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
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      if (!isActive(entry)) continue;
      const harness = harnessOfPid(entry);
      if (!harness) continue;
      out.push({ harness, cwd: readCwd(entry) });
    }
  } catch {
    // /proc unavailable (non-linux): no live process signal
  }
  return out;
}

function isActive(pid: string): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state === "R" || state === "S" || state === "D";
  } catch {
    return false;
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

function readComm(pid: string): string | undefined {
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

function readCwd(pid: string): string | undefined {
  try {
    return readlinkSync(`/proc/${pid}/cwd`);
  } catch {
    return undefined;
  }
}
