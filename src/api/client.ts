import { EventEmitter } from "node:events";
import WebSocket from "ws";
import { Session } from "../core/session";
import { ServerToClient } from "./messages";

export interface ClientOptions {
  url?: string;
  port?: number;
}

export class DaemonClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private url: string;
  private retryMs = 1000;
  private closed = false;
  private connected = false;

  constructor(opts: ClientOptions = {}) {
    super();
    this.url =
      opts.url ?? `ws://127.0.0.1:${opts.port ?? 37890}/ws`;
  }

  connect(): void {
    this.closed = false;
    this.open();
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  private open(): void {
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.on("open", () => {
      this.connected = true;
      this.retryMs = 1000;
      this.emit("open");
      ws.send(JSON.stringify({ type: "subscribe", wants: "all" }));
    });
    ws.on("message", (data) => {
      let msg: ServerToClient;
      try {
        msg = JSON.parse(String(data)) as ServerToClient;
      } catch {
        return;
      }
      this.emit("message", msg);
      switch (msg.type) {
        case "snapshot":
          this.emit("snapshot", msg.sessions);
          break;
        case "session:update":
          this.emit("session:update", msg.session);
          break;
        case "session:remove":
          this.emit("session:remove", msg.id);
          break;
        default:
          break;
      }
    });
    ws.on("close", () => {
      this.connected = false;
      this.emit("close");
      if (!this.closed) {
        setTimeout(() => this.open(), this.retryMs);
        this.retryMs = Math.min(this.retryMs * 2, 15_000);
      }
    });
    ws.on("error", () => {
      // handled by close
    });
  }

  sessions(handler: (sessions: Session[]) => void): void {
    this.on("snapshot", handler);
    this.on("session:update", (s: Session) => handler([s]));
  }

  markSeen(id: string): void {
    if (this.ws && this.connected) {
      this.ws.send(JSON.stringify({ type: "seen", id }));
    }
  }
}
