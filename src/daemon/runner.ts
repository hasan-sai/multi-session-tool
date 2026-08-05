import { Adapter } from "../adapters/adapter";
import { Session } from "../core/session";
import { SessionStore } from "../core/store";
import { config } from "../core/config";
import { linkSessions } from "../core/link";
import { filterOpen } from "../core/live";
import { scanLiveHarnesses } from "../adapters/process";

export class Runner {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private lastSeen = new Map<string, number>();
  private seenAt = new Map<string, number>();

  constructor(
    private store: SessionStore,
    private adapters: Adapter[],
    private intervalMs: number = config.pollIntervalMs
  ) {}

  markSeen(id: string): void {
    this.seenAt.set(id, Date.now());
  }

  start(): void {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
  }

  async tick(): Promise<void> {
    if (this.stopped) return;
    const now = Date.now();
    const results = await Promise.all(
      this.adapters.map(async (adapter) => {
        try {
          return { adapter, sessions: (await adapter.poll()).sessions };
        } catch (err) {
          console.error(
            `[mst] adapter ${adapter.name} failed: ${(err as Error).message}`
          );
          return { adapter, sessions: [] };
        }
      })
    );

    const linked = linkSessions(results.flatMap((r) => r.sessions));
    const live = scanLiveHarnesses();
    const open = filterOpen(linked, live, now);
    const seen = new Set<string>();

    for (const session of open) {
      seen.add(session.id);
      this.lastSeen.set(session.id, now);
      this.applySeen(session, now);
      this.store.upsert(session);
    }

    for (const session of this.store.all()) {
      if (seen.has(session.id)) continue;
      const lastSeen = this.lastSeen.get(session.id) ?? 0;
      const vanished = now - lastSeen > config.removeGraceMs;
      const stale = now - session.lastActivityAt > config.doneMs;
      if (vanished || stale) {
        this.store.remove(session.id);
      }
    }
  }

  // A finished-but-unread session stops being "unread" once the user has
  // actually looked at it: either they explicitly marked it seen (jumped to
  // it from the dashboard) or its tmux pane is currently focused.
  private applySeen(session: Session, now: number): void {
    const paneActive = session.transports.some(
      (t) => t.type === "tmux" && t.active === true
    );
    if (paneActive) this.seenAt.set(session.id, now);
    const effectiveSeen = this.seenAt.get(session.id) ?? 0;
    if (session.status === "unread" && effectiveSeen >= session.lastActivityAt) {
      session.status = "idle";
      session.attentionReason = undefined;
    }
    session.meta = { ...session.meta, seenAt: effectiveSeen };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }
}
