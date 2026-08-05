import { statSync } from "node:fs";
import { join } from "node:path";
import { paths, config } from "../core/config";
import { Session, TransportRef } from "../core/session";
import { classify, AttentionSnapshot } from "../core/attention";
import { Adapter, AdapterResult } from "./adapter";
import { walkFiles, JsonlTailer, projectLabel, shortLine } from "./base";

interface ClaudeState {
  tailer: JsonlTailer;
  startedAt?: number;
  cwd?: string;
  model?: string;
  lastRole?: "user" | "assistant" | "tool" | "system";
  lastText?: string;
  lastEventType?: string;
  messageCount: number;
  lastEventAt: number;
  tailLines: string[];
  approvalPending: boolean;
  sawError: boolean;
}

const MAX_TAIL_LINES = 12;

export class ClaudeAdapter implements Adapter {
  readonly name = "claude";
  readonly harness = "claude" as const;

  private states = new Map<string, ClaudeState>();

  async poll(): Promise<AdapterResult> {
    const sessions: Session[] = [];
    const now = Date.now();
    const root = join(paths.claudeProjects, "projects");
    const files = walkFiles(root, ".jsonl").filter(
      (f) => (mtime(f) ?? 0) >= now - config.discoverHorizonMs
    );

    const seen = new Set<string>();
    for (const file of files) {
      seen.add(file);
      let st = this.states.get(file);
      if (!st) {
        st = this.buildState(file);
        this.states.set(file, st);
      }
      this.update(st);
      sessions.push(this.toSession(st, file, now));
    }

    for (const key of [...this.states.keys()]) {
      if (!seen.has(key) && (mtime(key) ?? 0) < now - config.doneMs) {
        this.states.delete(key);
      }
    }

    return { sessions };
  }

  private buildState(file: string): ClaudeState {
    return {
      tailer: new JsonlTailer(file),
      messageCount: 0,
      lastEventAt: 0,
      tailLines: [],
      approvalPending: false,
      sawError: false,
    };
  }

  private update(st: ClaudeState): void {
    const { parsed, mtime } = st.tailer.read();
    for (const raw of parsed) {
      this.handleLine(st, raw as Record<string, unknown>);
    }
    if (mtime) st.lastEventAt = Math.max(st.lastEventAt, mtime);
  }

  private handleLine(st: ClaudeState, obj: Record<string, unknown>): void {
    const type = obj["type"] as string | undefined;
    const ts = parseTs(obj["timestamp"]);

    if (type === "user" || type === "assistant") {
      const message = (obj["message"] as Record<string, unknown> | undefined) ?? {};
      const role = (message["role"] as string | undefined) ?? type;
      st.lastRole = role as ClaudeState["lastRole"];
      const content = message["content"];
      if (typeof message["cwd"] === "string") {
        st.cwd = message["cwd"];
      }
      if (!st.startedAt) st.startedAt = ts;
      const text = extractText(content);
      if (text) {
        st.lastText = text;
        pushTail(st, text);
      }
      st.messageCount++;

      if (type === "assistant" && contentHasApproval(content)) {
        st.approvalPending = true;
        st.lastEventType = "approval";
      } else if (type === "assistant") {
        st.approvalPending = false;
        st.lastEventType = "assistant";
      }
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }

    if (type === "tool_result") {
      st.lastRole = "tool";
      st.lastEventType = "tool_result";
      st.approvalPending = false;
      if (isErrorResult(obj)) st.sawError = true;
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }

    if (type === "system") {
      st.lastRole = "system";
      st.lastEventType = "system";
      if (ts) st.lastEventAt = Math.max(st.lastEventAt, ts);
      return;
    }
  }

  private toSession(st: ClaudeState, file: string, now: number): Session {
    const lastActivityAt = mtime(file) ?? st.lastEventAt;
    const idleMs = Math.max(0, now - lastActivityAt);
    const cwd = st.cwd;
    const snapshot: AttentionSnapshot = {
      harness: "claude",
      idleMs,
      lastEventType: st.approvalPending ? "approval" : st.lastEventType,
      lastRole: st.lastRole,
      lastText: st.lastText,
      tailText: st.tailLines.join("\n"),
      messageCount: st.messageCount,
    };
    const attention = classify(snapshot);

    const transports: TransportRef[] = [{ type: "logfile", target: file }];

    return {
      id: `claude:${file}`,
      harness: "claude",
      label: projectLabel(cwd) ?? `claude ${fmtTime(st.startedAt ?? now)}`,
      cwd,
      model: st.model,
      startedAt: st.startedAt ?? lastActivityAt,
      status: attention.status,
      attentionReason: attention.reason,
      lastActivityAt,
      lastEventAt: st.lastEventAt,
      lastLine: st.lastText ? shortLine(st.lastText) : undefined,
      transports,
      messageCount: st.messageCount,
      meta: { file, approvalPending: st.approvalPending },
    };
  }
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const item of content) {
    const it = item as Record<string, unknown>;
    if (it["type"] === "text") parts.push(String(it["text"] ?? ""));
    if (it["type"] === "tool_use") {
      const name = String(it["name"] ?? "tool");
      const input = it["input"] ? JSON.stringify(it["input"]) : "";
      parts.push(`[${name}] ${input}`);
    }
  }
  return parts.join("\n").trim();
}

function contentHasApproval(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some(
    (item) =>
      (item as Record<string, unknown>)["type"] === "tool_use" &&
      (item as Record<string, unknown>)["requiresApproval"] === true
  );
}

function isErrorResult(obj: Record<string, unknown>): boolean {
  const meta = obj["metadata"] as Record<string, unknown> | undefined;
  if (meta && meta["result"] === "error") return true;
  return false;
}

function pushTail(st: ClaudeState, text: string): void {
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
