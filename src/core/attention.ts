import { AttentionReason, Harness, SessionStatus } from "./session";
import { config } from "./config";

export interface AttentionSnapshot {
  harness: Harness;
  idleMs: number;
  pendingTurnMs?: number;
  lastEventType?: string;
  lastRole?: "user" | "assistant" | "tool" | "system";
  lastText?: string;
  tailText?: string;
  messageCount: number;
  askPrompt?: string;
  permissionPending?: boolean;
  turnComplete?: boolean;
  // pendingApproval: a live signal that the assistant is blocked waiting on the
  // user (e.g. a tool part that was never completed). Higher priority than a
  // plain "turn complete" so finished-but-awaiting-approval is not unread.
  pendingApproval?: boolean;
  // precise: the harness's turnComplete is authoritative (no live ask part /
  // pending signal in its transcript), so we must not guess "needs attention"
  // from trailing question marks on an otherwise-finished turn.
  precise?: boolean;
}

export interface AttentionResult {
  status: SessionStatus;
  reason?: AttentionReason;
}

const ASK_PATTERNS = [
  /"action"\s*:\s*"ask-user"/,
  /requires?\s+your\s+(approval|input|confirmation)/i,
  /please\s+(approve|confirm|review|let me know)/i,
  /waiting\s+for\s+(your|user)\s+(input|response|approval)/i,
  /\(y\/n\)/,
  /\[y\/n\]/,
  /\[yes\/no\]/,
];

const PROMPT_PATTERNS = [
  /allow\?/i,
  /continue\?/i,
  /proceed\?/i,
  /run\s+this\?/i,
  /approve\s+this\?/i,
  /requires?\s+(your\s+)?(approval|confirmation|permission)/i,
  /please\s+approve/i,
  /waiting\s+for\s+(your\s+)?input/i,
  /press\s+(enter|any\s+key)/i,
  /select\s+(an\s+option|a\s+command)/i,
  /choose\s+an\s+option/i,
  /\(use\s+arrow\s+keys\)/i,
  /waiting\s+for\s+(?:background\s+)?terminal/i,
  /waiting\s+for\s+(your\s+)?input/i,
];

const ERROR_PATTERNS = [
  /^\s*error[:\s]/i,
  /^fatal[:\s]/i,
  /unhandled\s+exception/i,
  /command\s+failed\b/i,
];

const QUESTION_END = /[?？]\s*$/;

export function hasPrompt(text: string): boolean {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return false;
  const last = lines[lines.length - 1];
  return PROMPT_PATTERNS.some((re) => re.test(last)) || QUESTION_END.test(last);
}

export function hasErrorText(text: string): boolean {
  const lines = text.split("\n").slice(-20);
  return lines.some((l) => ERROR_PATTERNS.some((re) => re.test(l)));
}

export function classify(snap: AttentionSnapshot): AttentionResult {
  const { idleMs } = snap;

  if (hasError(snap)) {
    return { status: "error", reason: "error" };
  }

  // opencode signals it is waiting on the user through its part table: an
  // "ask" part (question tool) or a tool part stuck in "pending" (permission
  // prompt). These are live while opencode is blocked, so they win over the
  // "recently active" running buffer.
  if (snap.permissionPending) {
    return { status: "needs-attention", reason: "prompt" };
  }
  if (snap.askPrompt) {
    return { status: "needs-attention", reason: "ask-user" };
  }

  // A harness (e.g. codex) that emitted an escalated tool call whose output was
  // never written is blocked on a permission prompt. Unlike permissionPending,
  // this can happen mid-turn (turnComplete false): the transcript freezes on
  // the escalated call, so a quiet grace beyond the normal step gap is what
  // separates "waiting on the user" from "about to keep running".
  if (snap.pendingApproval && idleMs > config.finishGraceMs) {
    return { status: "needs-attention", reason: "approval" };
  }

  // opencode bumps session.time_updated to the newest part when a step/turn
  // boundary is written. Combined with a short quiet grace (longer than the
  // ~2-3s gaps between steps mid-turn) this means the assistant genuinely
  // finished responding — flip to unread instead of waiting out the full
  // "recently active" buffer.
  if (snap.turnComplete && snap.lastRole === "assistant" && idleMs > config.finishGraceMs) {
    if (snap.pendingApproval) {
      return { status: "needs-attention", reason: "approval" };
    }
    // A completed turn means the agent finished responding — it is not waiting
    // on the user. Its final text may legitimately quote ask/approve phrases
    // (e.g. a review report listing an "ask-user" action) without asking
    // anything, so it must go to unread, not needs-attention.
    return { status: "unread" };
  }

  if (idleMs < config.activeMs) {
    return { status: "running" };
  }

  const ask = asksForInput(snap);
  if (ask) {
    return { status: "needs-attention", reason: "ask-user" };
  }

  // opencode streams its transcript as it works, so a quiet opencode turn
  // without a frozen tool part is just the model thinking or composing — its
  // genuine "stuck on the user" cases are the ask/pending-approval signals
  // handled above. Only codex's task_started marker makes a long quiet turn a
  // reliable stall signal.
  if (
    snap.harness !== "opencode" &&
    snap.pendingTurnMs !== undefined &&
    snap.pendingTurnMs > config.stalledMs &&
    idleMs > config.idleMs
  ) {
    return { status: "needs-attention", reason: "stalled" };
  }

  if (idleMs < config.idleMs && snap.pendingTurnMs !== undefined) {
    return { status: "running" };
  }

  // The agent finished responding (turn completed) and the ball is in the
  // user's court: "finished work I haven't engaged with". This fires soon
  // after the last output, not only after doneMs, so a finished session is
  // distinguishable from a generic idle one. For codex the only reliable
  // "done" signal is an explicit task_complete (turnComplete): a codex
  // transcript without one may simply be mid-task with no new writes, so it
  // must not be flagged unread while it could still be working.
  if (
    snap.pendingTurnMs === undefined &&
    snap.lastRole === "assistant" &&
    (snap.turnComplete === true || snap.harness !== "codex") &&
    idleMs > config.promptSilenceMs
  ) {
    return { status: "unread" };
  }

  if (idleMs > config.idleMs) {
    return { status: "idle" };
  }

  if (snap.lastRole) {
    return { status: "idle" };
  }

  return { status: "unknown" };
}

function asksForInput(snap: AttentionSnapshot): AttentionReason | null {
  const text = snap.lastText || "";
  const tail = snap.tailText || "";
  const hay = `${text}\n${tail}`;

  if (ASK_PATTERNS.some((re) => re.test(hay))) {
    return "ask-user";
  }

  if (text.trim().length > 0 && QUESTION_END.test(text.trim())) {
    return "ask-user";
  }

  return null;
}

function hasError(snap: AttentionSnapshot): boolean {
  if (
    snap.lastEventType === "error" ||
    snap.lastEventType === "agent_error" ||
    snap.lastEventType === "error_message"
  ) {
    return true;
  }
  if (snap.tailText) {
    return hasErrorText(snap.tailText);
  }
  return false;
}
