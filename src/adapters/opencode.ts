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
  prompt?: string;
  status?: string;
  tool?: string;
  // true when the part carries a `metadata` object at all. opencode only
  // attaches metadata once a tool has run or completed; a tool stuck at
  // running/pending with no metadata has not started executing and is almost
  // certainly blocked on a permission prompt.
  hasMeta?: boolean;
  // true once a tool has streamed any output into metadata.output.
  streaming?: boolean;
  // for `tool: "question"` parts, the questions opencode is asking the user.
  questionText?: string;
}

export function parsePartData(
  data: string,
  time?: number
): ParsedPart | undefined {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return undefined;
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
  // opencode writes `metadata.output` as an empty string the moment a tool
  // part is created (before it runs), so an output that is present-but-empty
  // means the tool has NOT started streaming — only a non-empty output counts.
  const output =
    metadata && typeof metadata["output"] === "string" ? metadata["output"] : "";
  const tool = typeof d["tool"] === "string" ? d["tool"] : undefined;
  const input =
    state && typeof state["input"] === "object" && state["input"] !== null
      ? (state["input"] as Record<string, unknown>)
      : undefined;
  const questions =
    input && Array.isArray(input["questions"]) ? input["questions"] : undefined;
  const questionText = questions
    ? questions
        .map((q) => {
          const r = q as Record<string, unknown>;
          return typeof r["question"] === "string" ? r["question"] : undefined;
        })
        .filter((s): s is string => typeof s === "string" && s.length > 0)
        .join(" | ")
    : undefined;
  return {
    type,
    time: Number(time) || 0,
    text,
    prompt,
    status:
      state && typeof state["status"] === "string"
        ? state["status"]
        : undefined,
    tool,
    hasMeta: metadata !== undefined,
    streaming: output.length > 0,
    questionText: questionText || undefined,
  };
}

// A permission wait shows up as a tool part stuck at running/pending that has
// streamed no output: opencode blocks the tool before executing it, so the
// part freezes (its time_updated stops advancing) and nothing newer closes the
// turn. opencode may still stream text parts after the tool was created, so
// the newest part is not necessarily the tool — instead scan newest-first for
// the first tool part before any step-finish. A tool that is actually
// executing streams output into metadata.output and keeps its time_updated
// moving, so an output-less running/pending tool with a frozen clock is the
// permission-wait signature. Note the metadata object itself is NOT a reliable
// discriminator: opencode writes `metadata.output:""` for bash at creation, so
// blocked parts may carry an empty-output metadata — only streamed (non-empty)
// output proves the tool really ran.
export function blockedTool(parts: ParsedPart[]): ParsedPart | undefined {
  for (const p of parts) {
    if (p.type === "step-finish") break;
    if (p.type !== "tool") continue;
    const pending = p.status === "pending" || p.status === "running";
    if (!pending || p.streaming) return undefined;
    return p;
  }
  return undefined;
}

export function isApprovalWait(
  parts: ParsedPart[],
  now: number,
  approvalMs = config.approvalMs
): boolean {
  const p = blockedTool(parts);
  return p !== undefined && now - p.time >= approvalMs;
}

// opencode asks the user via the `question` tool: a part with tool:"question"
// stays running/pending until the user answers (metadata/answers only appear
// on completion). An unanswered question part is an unambiguous "waiting on the
// user" signal, so it needs no freeze threshold.
export function pendingQuestion(parts: ParsedPart[]): ParsedPart | undefined {
  for (const p of parts) {
    if (p.type === "step-finish") break;
    if (p.type !== "tool") continue;
    if (p.tool !== "question") return undefined;
    const pending = p.status === "pending" || p.status === "running";
    if (pending && p.questionText) return p;
    return undefined;
  }
  return undefined;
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
    // "waiting on the user" signal. opencode asks the user with a `question`
    // tool part that stays running until answered (purple prompt).
    const questionPart = pendingQuestion(parts);
    const askPrompt = questionPart?.questionText;
    // A tool part stuck at running/pending with no metadata and no streamed
    // output means opencode blocked it on a permission prompt before executing
    // it. opencode streams text parts after creating the tool, so we scan for
    // the newest uncompleted tool rather than the newest part overall. The
    // tool's own timestamp is frozen while blocked, so the freeze clock starts
    // at the tool part, not at the trailing text.
    const pendingApproval = isApprovalWait(parts, now);
    const lastTextPart = parts.find((p) => p.type === "text" && p.text);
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
      const part = parsePartData(r.data, r.time_updated);
      if (part) parts.push(part);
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
