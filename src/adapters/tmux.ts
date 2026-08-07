import { execFile } from "node:child_process";
import { existsSync, readFileSync, readlinkSync } from "node:fs";
import { config } from "../core/config";
import { Session, TransportRef } from "../core/session";
import { hasPrompt, hasErrorText } from "../core/attention";
import { Adapter, AdapterResult } from "./adapter";
import { projectLabel, sessionIdFromCmdline, shortLine } from "./base";

interface PaneRaw {
  session: string;
  windowIndex: string;
  windowName: string;
  paneIndex: string;
  paneId: string;
  command: string;
  cwd: string;
  active: boolean;
  dead: boolean;
  pid: number;
}

interface PaneState {
  lastContent: string;
  lastChangedAt: number;
}

const STATUS_LINE_RE = [
  /^\s*[•·▪⬝●]\s*(?:working|running|thinking|processing|starting)\b[^(]*\(.*\)\s*$/i,
  /^\s*[⬝▪▫◦◌○]+(?:\s+esc\s+interrupt)?[\s⬝▪▫◦◌○]*$/i,
  /\(\s*\d+(?:[hms\s\d:]*•\s*esc|m\s+\d+s)/i,
];

const HARNESS_BY_COMMAND: Record<string, Session["harness"]> = {
  codex: "codex",
  claude: "claude",
  "claude-code": "claude",
  opencode: "opencode",
};

interface TreeMatch {
  harness: Session["harness"];
  pid: number;
  cwd: string | undefined;
}

export class TmuxAdapter implements Adapter {
  readonly name = "tmux";
  readonly harness = "generic" as const;

  private states = new Map<string, PaneState>();

  async poll(): Promise<AdapterResult> {
    const panes = await listPanes();
    if (!panes) return { sessions: [] };

    const sessions: Session[] = [];
    const now = Date.now();

    for (const pane of panes) {
      const match =
        treeMatch(pane.pid) ?? directMatch(pane.command);
      if (!match) continue;

      const content = await capturePane(pane);
      const st = this.track(pane.paneId, content);
      const idleMs = Math.max(0, now - st.lastChangedAt);
      const { status, reason, working } = tmuxStatus(pane.dead, idleMs, content);

      const lastLine = lastLineOf(content);
      const target = `${pane.session}:${pane.windowIndex}.${pane.paneIndex}`;
      const transports: TransportRef[] = [
        { type: "tmux", target, active: pane.active },
      ];
      const cwd = match.cwd ?? pane.cwd;
      const linkedId =
        match.pid > 0
          ? sessionIdFromCmdline(match.harness, readCmdline(match.pid))
          : undefined;

      sessions.push({
        id: `tmux:${target}`,
        harness: match.harness,
        label: projectLabel(cwd) ?? `${match.harness} ${target}`,
        cwd,
        startedAt: now - Math.min(idleMs, now),
        status,
        attentionReason: reason,
        lastActivityAt: st.lastChangedAt,
        lastEventAt: st.lastChangedAt,
        lastLine: lastLine ? shortLine(lastLine) : undefined,
        transports,
        messageCount: 0,
        meta: { paneId: pane.paneId, silentForMs: idleMs, procPid: match.pid, working, linkedId },
      });
    }

    return { sessions };
  }

  private track(paneId: string, content: string): PaneState {
    const prev = this.states.get(paneId);
    const norm = content
      .split("\n")
      .filter((l) => !STATUS_LINE_RE.some((re) => re.test(l)))
      .join("\n");
    if (prev && prev.lastContent === norm) {
      return prev;
    }
    const st: PaneState = { lastContent: norm, lastChangedAt: Date.now() };
    this.states.set(paneId, st);
    return st;
  }
}

function directMatch(command: string): TreeMatch | null {
  const harness = HARNESS_BY_COMMAND[command];
  return harness ? { harness, pid: 0, cwd: undefined } : null;
}

function treeMatch(pid: number): TreeMatch | null {
  if (pid <= 0 || !existsSync("/proc")) return null;
  const seen = new Set<number>();
  const queue = [pid];
  while (queue.length > 0) {
    const p = queue.shift() as number;
    if (seen.has(p)) continue;
    seen.add(p);
    const comm = readComm(p);
    if (comm && isActiveProc(p)) {
      const harness = HARNESS_BY_COMMAND[comm];
      if (harness) return { harness, pid: p, cwd: readCwd(p) };
      if (comm === "node" || comm.startsWith("node-")) {
        const cl = readCmdline(p).toLowerCase();
        if (!cl.includes("mst") && (cl.includes("codex") || cl.includes("claude") || cl.includes("opencode"))) {
          const harness = cl.includes("claude")
            ? "claude"
            : cl.includes("opencode")
              ? "opencode"
              : "codex";
          return { harness, pid: p, cwd: readCwd(p) };
        }
      }
    }
    queue.push(...readChildren(p));
  }
  return null;
}

function isActiveProc(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const state = stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
    return state === "R" || state === "S" || state === "D";
  } catch {
    return false;
  }
}

function readChildren(pid: number): number[] {
  const dir = `/proc/${pid}/task/${pid}/children`;
  try {
    return readFileSync(dir, "utf8")
      .trim()
      .split(/\s+/)
      .filter((s) => s.length > 0)
      .map(Number);
  } catch {
    return [];
  }
}

function readComm(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
  } catch {
    return undefined;
  }
}

function readCmdline(pid: number): string {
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

export function tmuxStatus(
  dead: boolean,
  idleMs: number,
  content: string
): { status: Session["status"]; reason?: Session["attentionReason"]; working: boolean } {
  if (dead) return { status: "unread", working: false };
  // codex's "• Waiting for background terminal (N • esc to interrupt)" status
  // line means the harness is blocked on a background process (often one that
  // needs input). Its live countdown keeps the pane looking "recently active",
  // so this must be checked before the running buffer, not after an idle gap.
  if (hasWaitingMarker(content)) {
    return { status: "needs-attention", reason: "prompt", working: false };
  }
  if (idleMs < config.activeMs) {
    // A prompt that's been on screen for even a few quiet seconds means the
    // harness is waiting on the user — don't let the "recently active" buffer
    // hide it.
    if (idleMs > config.promptSilenceMs && hasPrompt(content)) {
      return { status: "needs-attention", reason: "prompt", working: false };
    }
    return { status: "running", working: false };
  }
  if (hasErrorText(content)) return { status: "error", reason: "error", working: false };
  if (hasPrompt(content)) {
    return { status: "needs-attention", reason: "prompt", working: false };
  }
  // The harness itself claims it is mid-turn (codex's "• Working (12m 30s • esc
  // to interrupt)" / "• Running <cmd>" status lines). Long tasks can stream no
  // pane updates and no transcript writes for many minutes, so a frozen screen
  // must not be read as a stall while this marker is present. This is a strong
  // "not waiting on the user" signal: the harness never draws its working
  // marker and its approval prompt at the same time.
  if (hasWorkingMarker(content)) return { status: "running", working: true };
  if (idleMs > config.doneMs) return { status: "idle", working: false };
  if (idleMs > config.idleMs) return { status: "idle", working: false };
  return { status: "unknown", working: false };
}

const WAITING_MARKER_RE = [
  /^\s*[•·▪⬝●]\s*waiting\s+for\b/i,
];

const WORKING_MARKER_RE = [
  /^\s*[•·▪⬝●]\s*(?:working|thinking|processing|starting)\s*\(/i,
  /^\s*[•·▪⬝●]\s*running\b/i,
];

function hasWorkingMarker(content: string): boolean {
  return content
    .split("\n")
    .some((l) => WORKING_MARKER_RE.some((re) => re.test(l)));
}

function hasWaitingMarker(content: string): boolean {
  return content
    .split("\n")
    .some((l) => WAITING_MARKER_RE.some((re) => re.test(l)));
}

function lastLineOf(content: string): string | undefined {
  const lines = content
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .filter((l) => l.length > 0);
  return lines[lines.length - 1];
}

async function listPanes(): Promise<PaneRaw[] | null> {
  const fmt = [
    "#{session_name}",
    "#{window_index}",
    "#{window_name}",
    "#{pane_index}",
    "#{pane_id}",
    "#{pane_current_command}",
    "#{pane_current_path}",
    "#{window_active}",
    "#{pane_active}",
    "#{pane_dead}",
    "#{pane_pid}",
  ].join("\u001f");
  try {
    const out = await run("tmux", [
      "list-panes",
      "-a",
      "-F",
      fmt,
    ]);
    if (!out) return [];
    return out
      .split("\n")
      .filter((l) => l.length > 0)
      .map((line) => {
        const [session, windowIndex, windowName, paneIndex, paneId, command, cwd, windowActive, paneActive, dead, pid] =
          line.split("\u001f");
        return {
          session,
          windowIndex,
          windowName,
          paneIndex,
          paneId,
          command: command ?? "",
          cwd: cwd ?? "",
          active: windowActive === "1" && paneActive === "1",
          dead: dead === "1",
          pid: Number(pid ?? 0),
        };
      });
  } catch {
    return null;
  }
}

async function capturePane(pane: PaneRaw): Promise<string> {
  const target = `${pane.session}:${pane.windowIndex}.${pane.paneIndex}`;
  try {
    return await run("tmux", ["capture-pane", "-t", target, "-p", "-S", "-50"]);
  } catch {
    return "";
  }
}

export function tmuxJump(target: string): void {
  const [session, winPane] = splitTarget(target);
  if (!winPane) return;
  void run("tmux", ["select-window", "-t", `${session}:${winPane}`]).catch(() => {
    // pane may have vanished; nothing to focus
  });
  const [win, pane] = winPane.split(".");
  if (pane) {
    void run("tmux", ["select-pane", "-t", `${session}:${win}.${pane}`]).catch(() => {
      // ignore
    });
  }
}

function splitTarget(target: string): [string, string | undefined] {
  const idx = target.indexOf(":");
  if (idx === -1) return [target, undefined];
  return [target.slice(0, idx), target.slice(idx + 1)];
}

export function run(
  cmd: string,
  args: string[],
  timeout = 3000
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      }
    );
  });
}
