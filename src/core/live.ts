import { Session } from "./session";
import { config } from "./config";
import { LiveProcess } from "../adapters/process";

export function filterOpen(
  sessions: Session[],
  live: LiveProcess[],
  now: number
): Session[] {
  const newestByKey = new Map<string, Session>();
  for (const s of sessions) {
    if (!s.cwd) continue;
    const key = `${s.harness}\u0000${s.cwd}`;
    const cur = newestByKey.get(key);
    if (!cur || s.lastActivityAt > cur.lastActivityAt) {
      newestByKey.set(key, s);
    }
  }
  const processOpen = new Set<string>();
  for (const p of live) {
    if (!p.cwd) continue;
    const s = newestByKey.get(`${p.harness}\u0000${p.cwd}`);
    if (s) processOpen.add(s.id);
  }

  return sessions.filter((s) => {
    if (s.transports.some((t) => t.type === "tmux")) return true;
    if (now - s.lastActivityAt < config.openGraceMs) return true;
    return processOpen.has(s.id);
  });
}
