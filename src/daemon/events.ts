import { IncomingMessage, ServerResponse } from "node:http";
import { Session, SessionStatus } from "../core/session";
import { SessionStore } from "../core/store";

export interface IngestEvent {
  sessionId?: string;
  harness?: string;
  cwd?: string;
  label?: string;
  event: string;
  reason?: string;
  message?: string;
}

const EVENT_STATUS: Record<string, SessionStatus> = {
  "needs-attention": "needs-attention",
  "waiting-input": "needs-attention",
  approval: "needs-attention",
  stop: "idle",
  error: "error",
  start: "running",
};

export class EventsBridge {
  constructor(private store: SessionStore) {}

  handle(req: IncomingMessage, res: ServerResponse): void {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) req.destroy();
    });
    req.on("end", () => {
      let evt: IngestEvent;
      try {
        evt = JSON.parse(body) as IngestEvent;
      } catch {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "invalid json" }));
        return;
      }
      const applied = this.apply(evt);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, applied }));
    });
  }

  apply(evt: IngestEvent): boolean {
    const status = EVENT_STATUS[evt.event];
    if (!status) return false;

    let session: Session | undefined;
    if (evt.sessionId) {
      session = this.store.get(evt.sessionId);
    }
    if (!session && evt.cwd && evt.harness) {
      session = this.store
        .all()
        .find((s) => s.harness === evt.harness && s.cwd === evt.cwd);
    }
    if (!session) return false;

    const updated: Session = {
      ...session,
      status,
      attentionReason:
        status === "needs-attention"
          ? ((evt.reason ?? "approval") as Session["attentionReason"])
          : undefined,
      lastLine: evt.message ?? session.lastLine,
      lastActivityAt: Date.now(),
    };
    this.store.upsert(updated);
    return true;
  }
}
