import { homedir } from "node:os";
import { join } from "node:path";

const env = (name: string, fallback: string): string =>
  process.env[name] || fallback;

export const paths = {
  codexSessions: env(
    "CODEX_SESSIONS_DIR",
    join(homedir(), ".codex", "sessions")
  ),
  claudeProjects: env("CLAUDE_CONFIG_DIR", join(homedir(), ".claude")),
  opencodeDb: env(
    "OPENCODE_DB",
    join(homedir(), ".local", "share", "opencode", "opencode.db")
  ),
};

export const config = {
  pollIntervalMs: numEnv("MST_POLL_INTERVAL_MS", 1000),
  activeMs: numEnv("MST_ACTIVE_MS", 30_000),
  idleMs: numEnv("MST_IDLE_MS", 60_000),
  doneMs: numEnv("MST_DONE_MS", 15 * 60_000),
  stalledMs: numEnv("MST_STALLED_MS", 5 * 60_000),
  // How long a tool part may sit at running/pending with no streamed output
  // before we call it a permission/approval wait. opencode blocks the tool
  // before executing it, freezing the part (its time_updated stops advancing)
  // until the user answers; a genuinely-executing tool keeps streaming output
  // into metadata.output. A short window is enough to catch real waits.
  approvalMs: numEnv("MST_APPROVAL_MS", 20_000),
  promptSilenceMs: numEnv("MST_PROMPT_SILENCE_MS", 5_000),
  finishGraceMs: numEnv("MST_FINISH_GRACE_MS", 10_000),
  discoverHorizonMs: numEnv("MST_HORIZON_MS", 4 * 60 * 60_000),
  notifyFreshMs: numEnv("MST_NOTIFY_FRESH_MS", 30 * 60_000),
  notifyDelayMs: numEnv("MST_NOTIFY_DELAY_MS", 60_000),
  openGraceMs: numEnv("MST_OPEN_GRACE_MS", 5 * 60_000),
  removeGraceMs: numEnv("MST_REMOVE_GRACE_MS", 30_000),
  wsPort: numEnv("MST_PORT", 37890),
  // Working-directory prefixes whose agent sessions are internal pipeline
  // runs (e.g. the no-mistakes skill's codex exec worktrees) and should not
  // surface in the dashboard. Comma-separated, matched as path prefixes.
  excludeCwdPrefixes: env("MST_EXCLUDE_CWD", join(homedir(), ".no-mistakes"))
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0),
};

export function isExcludedCwd(cwd?: string): boolean {
  if (!cwd) return false;
  const norm = cwd.endsWith("/") ? cwd : `${cwd}/`;
  return config.excludeCwdPrefixes.some((prefix) => {
    const p = prefix.endsWith("/") ? prefix : `${prefix}/`;
    return norm.startsWith(p) || norm === prefix;
  });
}

function numEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
