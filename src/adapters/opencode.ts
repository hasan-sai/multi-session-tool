import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { paths, config } from "../core/config";
import { Session, TransportRef } from "../core/session";
import { classify, AttentionSnapshot } from "../core/attention";
import { Adapter, AdapterResult } from "./adapter";
import { projectLabel, shortLine } from "./base";

interface OpencodeRow {
  id: string;
  directory: string | null;
  title: string | null;
  agent: string | null;
  model: string | null;
  time_created: number;
  time_updated: number;
}

interface LastMessage {
  role?: string;
  text?: string;
  modelID?: string;
  agent?: string;
}

interface ParsedPart {
  type: string;
  time: number;
  text?: string;
  status?: string;
  prompt?: string;
  streaming?: boolean;
}

export class OpencodeAdapter implements Adapter {
  readonly name = "opencode";
  readonly harness = "opencode" as const;

  private db: DatabaseSync | null = null;
  private tracked = new Map<string, { lastUpdated: number }>();

  async poll(): Promise<AdapterResult> {
    const db = this.open();
    const sessions: Session[] = [];
    const now = Date.now();
    if (!db) return { sessions };

    const rows = (db
      .prepare(
        `SELECT id, directory, title, agent, model, time_created, time_updated
         FROM session
         WHERE time_archived IS NULL AND time_updated > ?
         ORDER BY time_updated DESC`
      )
      .all(now - config.discoverHorizonMs) as unknown[]) as OpencodeRow[];

    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.id);
      this.tracked.set(row.id, { lastUpdated: row.time_updated });
      sessions.push(this.toSession(db, row, now));
    }

    for (const id of [...this.tracked.keys()]) {
      if (!seen.has(id) && now - (this.tracked.get(id)?.lastUpdated ?? 0) > config.doneMs) {
        this.tracked.delete(id);
      }
    }

    return { sessions };
  }

  private open(): DatabaseSync | null {
    if (this.db) return this.db;
    if (!existsSync(paths.opencodeDb)) return null;
    try {
      this.db = new DatabaseSync(paths.opencodeDb, { readOnly: true });
      return this.db;
    } catch {
      return null;
    }
  }

  private toSession(
    db: DatabaseSync,
    row: OpencodeRow,
    now: number
  ): Session {
    const last = this.lastMessage(db, row.id);
    const parts = this.recentParts(db, row.id, 40);
    const lastPartAt = parts.length > 0 ? parts[0].time : 0;
    const idleMs = Math.max(0, now - Math.max(row.time_updated, lastPartAt));
    const lastRole = normalizeRole(last.role);
    // opencode bumps session.time_updated to the newest part at step/turn
    // boundaries, so when it has caught up with the part stream the previous
    // step (and usually the whole turn) is finished.
    const turnComplete = parts.length > 0 && row.time_updated + 500 >= lastPartAt;

    // opencode streams its transcript into the `part` table in real time (text,
    // reasoning, tool calls, step boundaries). `message.data` carries no parts
    // for this setup, so the part table is the only accurate activity and
    // "waiting on the user" signal.
    const askPart = parts.find((p) => p.type === "ask");
    // A tool part sits in "pending" only for the instant before it starts
    // streaming (opencode flips it to "running" and writes `metadata.output`),
    // so a pending part that stays frozen marks a real permission wait.
    const permissionPending = parts.some(
      (p) =>
        p.type === "tool" &&
        p.status === "pending" &&
        now - p.time >= config.finishGraceMs
    );
    // opencode writes a tool part before running it and keeps it uncompleted
    // while it is blocked on a permission prompt (no step-finish follows, no
    // new parts stream, and the part is frozen at "running" — session
    // time_updated lags behind the part, so turnComplete stays false). A tool
    // that is actually executing streams output through `metadata.output`, so
    // the absence of that stream on the newest uncompleted tool means the
    // assistant is waiting on the user.
    const newest = parts[0];
    const pendingApproval =
      newest?.type === "tool" &&
      (newest.status === "running" || newest.status === "pending") &&
      !newest.streaming;
    const lastTextPart = parts.find((p) => p.type === "text" && p.text);
    const askPrompt = askPart?.prompt;
    const lastText = askPrompt ?? lastTextPart?.text;

    const tailParts = parts
      .filter(
        (p) =>
          (p.type === "text" || p.type === "reasoning" || p.type === "ask") &&
          p.text
      )
      .slice(0, 8)
      .reverse();
    const tailText = tailParts.map((p) => p.text).join("\n");

    let pendingSince: number | undefined;
    for (const p of parts) {
      if (p.type === "step-finish") break;
      pendingSince = p.time;
    }

    const snapshot: AttentionSnapshot = {
      harness: "opencode",
      idleMs,
      lastRole,
      lastText,
      tailText,
      askPrompt,
      permissionPending,
      turnComplete,
      pendingApproval,
      precise: true,
      pendingTurnMs:
        pendingSince !== undefined ? now - pendingSince : undefined,
      lastEventType: lastRole === "user" ? "user_message" : lastRole,
      messageCount: this.messageCount(db, row.id),
    };
    const attention = classify(snapshot);

    const transports: TransportRef[] = [
      { type: "sqlite", target: paths.opencodeDb },
    ];

    let model: string | undefined;
    try {
      model = last.modelID ?? JSON.parse(row.model ?? "{}")["id"];
    } catch {
      model = last.modelID;
    }

    const cwd = row.directory ?? undefined;

    return {
      id: row.id,
      harness: "opencode",
      label: row.title && row.title.length > 0 && row.title !== "New session"
        ? shortLine(row.title, 60)
        : projectLabel(cwd) ?? row.id,
      cwd,
      model,
      agent: row.agent ?? undefined,
      startedAt: row.time_created,
      status: attention.status,
      attentionReason: attention.reason,
      lastActivityAt: Math.max(row.time_updated, lastPartAt),
      lastEventAt: Math.max(row.time_updated, lastPartAt),
      lastLine: lastText ? shortLine(lastText) : undefined,
      transports,
      messageCount: snapshot.messageCount,
      meta: { dbUpdated: row.time_updated, lastPartAt, turnComplete, pendingApproval },
    };
  }

  private recentParts(
    db: DatabaseSync,
    sessionId: string,
    limit: number
  ): ParsedPart[] {
    const rows = db
      .prepare(
        `SELECT time_created, time_updated, data FROM part
         WHERE session_id = ? ORDER BY time_updated DESC LIMIT ?`
      )
      .all(sessionId, limit) as Array<{ time_updated: number; data: string }>;
    const parts: ParsedPart[] = [];
    for (const r of rows) {
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(r.data) as Record<string, unknown>;
      } catch {
        continue;
      }
      const type = typeof d["type"] === "string" ? d["type"] : "";
      const state = d["state"] as Record<string, unknown> | undefined;
      const text =
        typeof d["text"] === "string" && d["text"].length > 0
          ? d["text"]
          : undefined;
      const prompt =
        typeof d["prompt"] === "string"
          ? d["prompt"]
          : typeof d["question"] === "string"
            ? d["question"]
            : undefined;
      const metadata =
        state && typeof state["metadata"] === "object" && state["metadata"] !== null
          ? (state["metadata"] as Record<string, unknown>)
          : undefined;
      parts.push({
        type,
        time: Number(r.time_updated) || 0,
        text,
        prompt,
        status:
          state && typeof state["status"] === "string"
            ? state["status"]
            : undefined,
        streaming: typeof metadata?.["output"] === "string",
      });
    }
    return parts;
  }

  private lastMessage(db: DatabaseSync, sessionId: string): LastMessage {
    const row = db
      .prepare(
        `SELECT data FROM message WHERE session_id = ? ORDER BY time_created DESC LIMIT 1`
      )
      .get(sessionId) as { data: string } | undefined;
    if (!row) return {};
    try {
      const data = JSON.parse(row.data) as Record<string, unknown>;
      return {
        role: typeof data["role"] === "string" ? data["role"] : undefined,
        text: extractText(data),
        modelID: typeof data["modelID"] === "string" ? data["modelID"] : undefined,
        agent: typeof data["agent"] === "string" ? data["agent"] : undefined,
      };
    } catch {
      return {};
    }
  }

  private messageCount(db: DatabaseSync, sessionId: string): number {
    const row = db
      .prepare(`SELECT count(*) AS n FROM message WHERE session_id = ?`)
      .get(sessionId) as { n: number };
    return row?.n ?? 0;
  }
}

function extractText(data: Record<string, unknown>): string | undefined {
  if (typeof data["text"] === "string") return data["text"];
  const parts = data["parts"];
  if (Array.isArray(parts)) {
    const texts: string[] = [];
    for (const part of parts) {
      const p = part as Record<string, unknown>;
      if (p["type"] === "text" && typeof p["text"] === "string") {
        texts.push(p["text"]);
      }
    }
    if (texts.length > 0) return texts.join("\n");
  }
  const content = data["content"];
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const item of content) {
      const it = item as Record<string, unknown>;
      if (it["type"] === "text" && typeof it["text"] === "string") {
        texts.push(it["text"]);
      }
    }
    if (texts.length > 0) return texts.join("\n");
  }
  return undefined;
}

function normalizeRole(role?: string): "user" | "assistant" | "tool" | "system" | undefined {
  if (role === "user" || role === "assistant") return role;
  return undefined;
}
