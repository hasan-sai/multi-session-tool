import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import { Session } from "../core/session";
import { SessionStore } from "../core/store";
import { ServerToClient } from "../api/messages";
import { EventsBridge } from "./events";

export function startServer(
  store: SessionStore,
  port: number,
  version: string,
  host = "127.0.0.1",
  bridge?: EventsBridge,
  onSeen?: (id: string) => void
): void {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "POST" && req.url === "/api/events" && bridge) {
      bridge.handle(req, res);
      return;
    }
    if (req.method === "POST" && req.url?.startsWith("/api/sessions/") && req.url.endsWith("/seen") && onSeen) {
      const id = req.url.slice("/api/sessions/".length, -"/seen".length);
      res.writeHead(200, { "content-type": "application/json" });
      onSeen(decodeURIComponent(id));
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, version, sessions: store.all().length }));
      return;
    }
    if (req.url === "/api/sessions") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(store.all()));
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });

  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (socket: WebSocket) => {
    socket.send(
      JSON.stringify({ type: "hello", version } satisfies ServerToClient)
    );
    socket.send(
      JSON.stringify({
        type: "snapshot",
        sessions: store.all(),
      } satisfies ServerToClient)
    );
    socket.on("message", (data) => {
      try {
        const msg = JSON.parse(String(data)) as { type?: string; id?: string };
        if (msg.type === "seen" && typeof msg.id === "string" && onSeen) {
          onSeen(msg.id);
        }
      } catch {
        // ignore malformed inbound messages
      }
    });
  });

  const broadcast = (msg: ServerToClient): void => {
    const raw = JSON.stringify(msg);
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(raw);
      }
    }
  };

  store.on("update", (session: Session) => {
    broadcast({ type: "session:update", session });
  });
  store.on("remove", (id: string) => {
    broadcast({ type: "session:remove", id });
  });

  server.listen(port, host, () => {
    console.log(`[mst] daemon listening on http://${host}:${port} (ws://${host}:${port}/ws)`);
  });
}
