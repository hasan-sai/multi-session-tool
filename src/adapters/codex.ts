import { statSync } from "node:fs";
import { paths, config, isExcludedCwd } from "../core/config";
import { Session, TransportRef } from "../core/session";
import { classify, AttentionSnapshot } from "../core/attention";
import { Adapter, AdapterResult } from "./adapter";
import { walkFiles, JsonlTailer, projectLabel, shortLine } from "./base";

interface CodexState {
  tailer: JsonlTailer;
  sessionId?: string;
  startedAt?: number;
  cwd?: string;
  model?: string;
  lastEventType?: string;
  lastRole?: "user" | "assistant" | "tool" | "system";
  lastText?: string;
  firstUserText?: string;
  pendingTurnStartedAt?: number;
  messageCount: number;
  lastEventAt: number;
  tailLines: string[];
  sawError: boolean;
  pendingApproval: boolean;
  escalatedIds: Set<string>;
}

const MAX_TAIL_LINES = 12;

export class CodexAdapter implements Adapter {
  readonly name = "codex";
  readonly harness = "codex" as const;

  private states = new Map<string, CodexState>();

  async poll(): Promise<AdapterResult> {
    const sessions: Session[] = [];
    const now = Date.now();
    const files = walkFiles(paths.codexSessions, ".jsonl")
      .filter((f) => f.includes("/rollout-"))
      .filter((f) => (mtime(f) ?? 0) >= now - config.discoverHorizonMs);

    const seen = new Set<string>();
    for (const file of files) {
      const key = file;
      let st = this.states.get(key);
      if (!st) {
        st = this.buildState(file);
        this.states.set(key, st);
      }
      this.update(st);
      // A rollout always carries session_meta as its first line. Until it has
      // been parsed there is no stable id or cwd, so surfacing the session
      // would use a temporary `codex:<file>` id that duplicates the real one a
      // poll later. Wait for a stable identity instead.
      if (!st.sessionId) {
        this.states.delete(key);
        continue;
      }
      // Pipeline-spawned sessions (e.g. no-mistakes codex exec worktrees) run
      // in excluded working directories and are supervised by their own
      // daemon — they never need dashboard attention. Drop them so they don't
      // clutter the list and can't leave stale state behind.
      if (isExcludedCwd(st.cwd)) {
        this.states.delete(key);
        continue;
      }
      seen.add(key);
      sessions.push(this.toSession(st, file, now));
    }

    for (const key of [...this.states.keys()]) {
      if (!seen.has(key) && (mtime(key) ?? 0) < now - config.doneMs) {
        this.states.delete(key);
      }
    }

    return { sessions };
  }

  private buildState(file: string): CodexState {
    return {
      tailer: new JsonlTailer(file),
      messageCount: 0,
      lastEventAt: 0,
      tailLines: [],
      sawError: false,
      pendingApproval: false,
      escalatedIds: new Set(),
    };
  }

  private update(st: CodexState): void {
    const { parsed, mtime } = st.tailer.read();
    for (const raw of parsed) {
      this.handleLine(st, raw as Record<string, unknown>);
    }
    if (mtime) st.lastEventAt = Math.max(st.lastEventAt, mtime);
  }

  private handleLine(st: CodexState, obj: Record<string, unknown>): void {
    const type = obj["type"] as string | undefined;
    const payload = (obj["payload"] as Record<string, unknown> | undefined) ?? {};
    const ts = parseTs(obj["timestamp"]);

    if (type === "session_meta") {
      const p = payload as Record<string, unknown>;
      st.sessionId = (p["session_id"] as string) ?? undefined;
      st.cwd = (p["cwd"] as string) ?? undefined;
      st.model = (p["model"] as string) ?? undefined;
      st.startedAt = parseTs(p["timestamp"]) ?? ts;
      return;
    }

    if (type === "event_msg") {
      const et = payload["type"] as string | undefined;
      if (et === "task_started") {
        st.pendingTurnStartedAt = ts ?? Date.now();
        st.lastEventType = "task_started";
        clearEscalations(st);
      } else if (et === "task_complete") {
        st.pendingTurnStartedAt = undefined;
        st.lastEventType = "task_complete";
      } else if (et === "agent_message") {
        const msg = String(payload["message"] ?? "");
        st.lastText = msg;
        st.lastRole = "assistant";
        st.lastEventType = "agent_message";
        pushTail(st, msg);
      } else if (et === "user_message") {
        const msg = String(payload["message"] ?? payload["text"] ?? "");
        st.lastText = msg;
        st.lastRole = "user";
        st.lastEventType = "user_message";
        st.messageCount++;
        if (!st.firstUserText && msg.trim().length > 0) {
          st.firstUserText = msg;
        }
        clearEscalations(st);
      } else if (et === "agent_error" || et === "error") {
        st.sawError = true;
        st.lastEventType = et;
      }
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }

    if (type === "user_message") {
      const msg = String(payload["message"] ?? payload["text"] ?? "");
      st.lastText = msg;
      st.lastRole = "user";
      st.lastEventType = "user_message";
      st.messageCount++;
      if (!st.firstUserText && msg.trim().length > 0) {
        st.firstUserText = msg;
      }
      clearEscalations(st);
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }

    if (type === "response_item") {
      const pt = payload["type"] as string | undefined;
      if (pt === "message" && payload["role"] === "assistant") {
        const text = extractText(payload["content"]);
        if (text) {
          st.lastText = text;
          st.lastRole = "assistant";
          pushTail(st, text);
        }
        st.messageCount++;
      }
      if (pt === "custom_tool_call" || pt === "function_call") {
        const callId = payload["call_id"] as string | undefined;
        if (callId && isEscalatedCall(payload["input"])) {
          st.escalatedIds.add(callId);
          st.pendingApproval = true;
        }
      }
      if (pt === "custom_tool_call_output" || pt === "function_call_output") {
        const callId = payload["call_id"] as string | undefined;
        if (callId && st.escalatedIds.delete(callId)) {
          st.pendingApproval = st.escalatedIds.size > 0;
        }
      }
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }
  }

  private toSession(st: CodexState, file: string, now: number): Session {
    const lastActivityAt = mtime(file) ?? st.lastEventAt;
    const idleMs = Math.max(0, now - lastActivityAt);
    const pendingTurnMs =
      st.pendingTurnStartedAt !== undefined
        ? Math.max(0, now - st.pendingTurnStartedAt)
        : undefined;

    const snapshot: AttentionSnapshot = {
      harness: "codex",
      idleMs,
      pendingTurnMs,
      lastEventType: st.lastEventType,
      lastRole: st.lastRole,
      lastText: st.lastText,
      tailText: st.tailLines.join("\n"),
      messageCount: st.messageCount,
      turnComplete: st.lastEventType === "task_complete",
      pendingApproval: st.pendingApproval,
    };
    const attention = classify(snapshot);

    const transports: TransportRef[] = [
      { type: "logfile", target: file },
    ];

    return {
      id: st.sessionId ?? `codex:${file}`,
      harness: "codex",
      label: codexLabel(st, now),
      cwd: st.cwd,
      model: st.model,
      startedAt: st.startedAt ?? lastActivityAt,
      status: attention.status,
      attentionReason: attention.reason,
      lastActivityAt,
      lastEventAt: st.lastEventAt,
      lastLine: st.lastText ? shortLine(st.lastText) : undefined,
      transports,
      messageCount: st.messageCount,
      meta: {
        file,
        pendingTurnMs,
        turnComplete: st.lastEventType === "task_complete",
        pendingApproval: st.pendingApproval,
      },
    };
  }
}

function clearEscalations(st: CodexState): void {
  st.escalatedIds.clear();
  st.pendingApproval = false;
}

function isEscalatedCall(input: unknown): boolean {
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    if (record["sandbox_permissions"] === "require_escalated") return true;
  }
  return JSON.stringify(input ?? "").includes("require_escalated");
}

function codexLabel(st: CodexState, now: number): string {
  const proj = projectLabel(st.cwd);
  if (proj && !ID_LIKE.test(proj)) return proj;
  if (st.firstUserText) return shortLine(st.firstUserText, 60);
  return proj ?? `codex ${fmtTime(st.startedAt ?? now)}`;
}

const ID_LIKE = /^(?:0\d[A-Z0-9]{12,}|[0-9a-f]{12,}|[A-Z0-9_]{16,})$/;

function extractText(content: unknown): string {  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const it = item as Record<string, unknown>;
    if (it["type"] === "output_text" || it["type"] === "text") {
      parts.push(String(it["text"] ?? ""));
    }
  }
  return parts.join("\n").trim();
}

function pushTail(st: CodexState, text: string): void {
  const truncated = text.split("\n").slice(0, 3).join("\n").slice(0, 300);
  st.tailLines.push(truncated);
  if (st.tailLines.length > MAX_TAIL_LINES) {
    st.tailLines.splice(0, st.tailLines.length - MAX_TAIL_LINES);
  }
}

function parseTs(raw: unknown): number | undefined {
  if (typeof raw === "number") return raw;
  if (typeof raw === "string") {
    const n = Date.parse(raw);
    return Number.isNaN(n) ? undefined : n;
  }
  return undefined;
}

function mtime(file: string): number | undefined {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return undefined;
  }
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
