import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Session } from "../core/session";
import { tmuxJump } from "./tmux";

export interface JumpResult {
  kind: "tmux" | "resume" | "attach" | "none";
  detail?: string;
}

// Jump to a session: if it is attached to a tmux pane, focus that pane; a
// plain terminal session (transcripts only) can't be focused on Wayland, so
// spawn a new terminal running the harness's resume command for the session id
// (codex resume / opencode -s) in the session's cwd.
export function jumpToSession(s: Session): JumpResult {
  const tmux = s.transports.find((t) => t.type === "tmux");
  if (tmux?.target) {
    tmuxJump(tmux.target);
    return { kind: "tmux", detail: tmux.target };
  }
  return spawnResume(s);
}

function spawnResume(s: Session): JumpResult {
  const cmd = resumeCommand(s);
  if (!cmd) return { kind: "none", detail: "no jump target for this session" };
  const terminal = pickTerminal();
  if (!terminal) {
    return { kind: "none", detail: "no terminal emulator found" };
  }
  const args: string[] = [];
  if (s.cwd) args.push(`--working-directory=${s.cwd}`);
  args.push("--", ...cmd);
  const attach = cmd.length === 1;
  try {
    const child = spawn(terminal, args, {
      detached: true,
      stdio: "ignore",
    });
    child.unref();
    return {
      kind: attach ? "attach" : "resume",
      detail: `${terminal} ${cmd.join(" ")}`,
    };
  } catch (err) {
    return { kind: "none", detail: (err as Error).message };
  }
}

const SESSION_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A live process-only session (plain terminal, no transcript yet) has no
// resumable id, so fall back to opening a fresh harness in its cwd.
function harnessCli(s: Session): string[] | null {
  if (s.harness === "codex") return ["codex"];
  if (s.harness === "opencode") return ["opencode"];
  if (s.harness === "claude") return ["claude"];
  return null;
}

function processPid(s: Session): number | null {
  const t = s.transports.find((x) => x.type === "pty");
  const pid = t ? parseInt(String(t.target).replace(/^pid:/, ""), 10) : NaN;
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

function resumeCommand(s: Session): string[] | null {
  if (SESSION_ID_RE.test(s.id)) {
    if (s.harness === "codex") return ["codex", "resume", s.id];
    if (s.harness === "opencode") return ["opencode", "-s", s.id];
  }
  if (processPid(s)) return harnessCli(s);
  return null;
}

function pickTerminal(): string | null {
  if (process.env.MST_TERMINAL) return process.env.MST_TERMINAL;
  const candidates = [
    "gnome-terminal",
    "x-terminal-emulator",
    "kgx",
    "konsole",
    "xfce4-terminal",
    "kitty",
    "alacritty",
  ];
  const dirs = (process.env.PATH ?? "").split(":");
  for (const cand of candidates) {
    if (dirs.some((d) => d && existsSync(join(d, cand)))) return cand;
  }
  return null;
}
