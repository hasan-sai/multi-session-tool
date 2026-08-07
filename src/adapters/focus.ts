import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";

// Process comm names that count as "a terminal emulator hosting tmux". The
// kernel truncates comm to 15 chars, so long names appear shortened
// ("gnome-terminal-server" -> "gnome-terminal-", ".real" -> ".").
const TERMINAL_COMMS = new Set([
  "gnome-terminal-server",
  "gnome-terminal-",
  "gnome-terminal",
  "gnome-terminal.real",
  "gnome-terminal.",
  "gnome-console",
  "kgx",
  "kitty",
  "alacritty",
  "konsole",
  "xfce4-terminal",
  "wezterm",
  "foot",
  "xterm",
  "urxvt",
  "rxvt",
  "st",
  "termite",
  "tilix",
  "contour",
  "ghostty",
]);

function isTerminalComm(comm: string): boolean {
  if (TERMINAL_COMMS.has(comm)) return true;
  // A truncated comm is a prefix of the full name we know about.
  for (const known of TERMINAL_COMMS) {
    if (known.startsWith(comm) && comm.length >= 8) return true;
  }
  return false;
}

export { isTerminalComm };

interface ProcInfo {
  ppid: number;
  ttyNr: number;
}

function procInfo(pid: number): ProcInfo | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const rest = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
    return { ppid: Number(rest[1]), ttyNr: Number(rest[4]) };
  } catch {
    return null;
  }
}

function procComm(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
  } catch {
    return undefined;
  }
}

function procPids(): number[] {
  const out: number[] = [];
  try {
    for (const entry of readdirSync("/proc")) {
      if (/^\d+$/.test(entry)) out.push(Number(entry));
    }
  } catch {
    // /proc unavailable
  }
  return out;
}

function ttyNrOf(path: string): number | null {
  try {
    return statSync(path).rdev;
  } catch {
    return null;
  }
}

// The tmux client for a session, as reported by `tmux list-clients -t <session>`.
function tmuxClientTty(session: string | undefined): string | null {
  try {
    const args = ["list-clients"];
    if (session) args.push("-t", session);
    args.push("-F", "#{client_tty}");
    const out = execFileSync("tmux", args, { encoding: "utf8", timeout: 3000 });
    return out.split("\n").map((l) => l.trim()).find((l) => l.length > 0) ?? null;
  } catch {
    return null;
  }
}

// Walk from every process attached to the tty up to a known terminal emulator
// (the process whose window should be raised to show the tmux session).
function terminalPidForTty(ttyPath: string): number | null {
  const ttyNr = ttyNrOf(ttyPath);
  if (ttyNr == null) return null;
  const attached = procPids().filter((pid) => procInfo(pid)?.ttyNr === ttyNr);
  if (attached.length === 0) return null;

  const seen = new Set<number>();
  for (const pid of attached) {
    let p = pid;
    for (let i = 0; i < 64 && p > 1; i++) {
      if (seen.has(p)) break;
      seen.add(p);
      const comm = procComm(p);
      if (comm && isTerminalComm(comm)) return p;
      const info = procInfo(p);
      if (!info || info.ppid <= 0) break;
      p = info.ppid;
    }
  }
  return null;
}

function run(cmd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 3000, encoding: "utf8" }, (err, stdout) => {
      if (err) resolve({ ok: false, out: (err as Error).message });
      else resolve({ ok: true, out: stdout });
    });
  });
}

// Activate a window via the bundled GNOME Shell extension (works on Wayland).
// Falls back to X11 tools (xdotool / wmctrl) when the extension is unavailable.
export async function focusWindow(pid: number): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0) return false;

  const ext = await run("gdbus", [
    "call",
    "--session",
    "--dest",
    "org.gnome.Shell",
    "--object-path",
    "/org/mst/WindowFocus",
    "--method",
    "org.mst.WindowFocus1.ActivateWindow",
    String(pid),
  ]);
  if (ext.ok && ext.out.includes("true")) return true;

  if (process.platform === "linux" && process.env.DISPLAY) {
    if (existsSync("/usr/bin/xdotool")) {
      const search = await run("xdotool", ["search", "--pid", String(pid)]);
      const ids = search.out.trim().split(/\s+/).filter((s) => s.length > 0);
      if (ids.length > 0) {
        const act = await run("xdotool", ["windowactivate", "--sync", ids[0]]);
        if (act.ok) return true;
      }
    }
    if (existsSync("/usr/bin/wmctrl")) {
      const act = await run("wmctrl", ["-a", `pid:${pid}`]);
      if (act.ok) return true;
    }
  }
  return false;
}

// After jumping to a tmux session, bring the terminal window hosting that
// tmux client to the foreground so the jump is visible even when the user is
// looking at another application.
export async function focusTmuxTerminal(tmuxTarget: string): Promise<boolean> {
  const session = tmuxTarget.split(":")[0];
  const tty = tmuxClientTty(session || undefined);
  if (!tty) return false;
  const pid = terminalPidForTty(tty);
  if (pid == null) return false;
  return focusWindow(pid);
}
