import { Session, SessionStatus } from "../core/session";
import { SessionStore } from "../core/store";
import { config } from "../core/config";
import { run } from "../adapters/tmux";

const ATTENTION_STATUSES: SessionStatus[] = ["needs-attention", "error"];
const RE_NOTIFY_MS = 10 * 60_000;

interface Known {
  status: SessionStatus;
  enteredAt: number;
  lastNotified: number;
}

export class Notifier {
  private known = new Map<string, Known>();

  constructor(store: SessionStore) {
    store.on("update", (s) => this.onUpdate(s));
  }

  private onUpdate(s: Session): void {
    const now = Date.now();
    const prev = this.known.get(s.id);

    // Baseline: don't ping for sessions that were already in an attention
    // state before we saw them (daemon start, old transcript backlog).
    if (!prev) {
      this.known.set(s.id, { status: s.status, enteredAt: now, lastNotified: 0 });
      return;
    }

    if (!ATTENTION_STATUSES.includes(s.status)) {
      this.known.set(s.id, { status: s.status, enteredAt: now, lastNotified: 0 });
      return;
    }

    // Just entered the blocked state: start the clock, don't notify yet.
    if (prev.status !== s.status) {
      this.known.set(s.id, { status: s.status, enteredAt: now, lastNotified: 0 });
      return;
    }

    // Debounce: only notify once the session has been continuously blocked
    // for a while, so flickering sessions don't spam.
    if (now - prev.enteredAt < config.notifyDelayMs) return;

    const stale =
      now - s.lastActivityAt > config.notifyFreshMs &&
      now - prev.lastNotified < config.notifyFreshMs;
    if (stale || now - prev.lastNotified < RE_NOTIFY_MS) return;

    this.known.set(s.id, { ...prev, lastNotified: now });
    this.notify(s);
  }

  private notify(s: Session): void {
    const title = `mst: ${humanLabel(s)} needs attention`;
    const body = `${reasonLabel(s)}${s.lastLine ? ` — ${s.lastLine.slice(0, 100)}` : ""}`;
    console.log(`[mst] ATTENTION: ${s.label} (${s.attentionReason ?? s.status})`);
    run("notify-send", ["-a", "mst", "-u", "normal", title, body]).catch(
      () => {
        // notify-send unavailable: fall back to the terminal bell on the daemon
        process.stdout.write("\x07");
      }
    );
  }
}

function reasonLabel(s: Session): string {
  switch (s.attentionReason) {
    case "ask-user":
      return "Waiting on your input";
    case "approval":
      return "Needs approval";
    case "prompt":
      return "Prompt on screen — waiting on you";
    case "stalled":
      return "No response for a while (stalled)";
    case "error":
      return "Agent error";
    default:
      return "Needs attention";
  }
}

function humanLabel(s: Session): string {
  if (!ID_LIKE.test(s.label)) return s.label;
  if (s.cwd) {
    const base = s.cwd.split("/").filter((p) => p.length > 0).pop() ?? "";
    if (!ID_LIKE.test(base)) return base;
    const parent =
      s.cwd.split("/").filter((p) => p.length > 0).slice(-2, -1)[0] ?? "";
    if (!ID_LIKE.test(parent)) return parent;
  }
  return `${s.harness} session`;
}

const ID_LIKE = /^(?:0\d[A-Z0-9]{12,}|[0-9a-f]{12,}|[A-Z0-9_]{16,})$/;
