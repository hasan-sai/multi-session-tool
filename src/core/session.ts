export type Harness = "codex" | "claude" | "opencode" | "generic";

export type SessionStatus =
  | "running"
  | "needs-attention"
  | "idle"
  | "error"
  | "unread"
  | "unknown";

export type AttentionReason =
  | "ask-user"
  | "approval"
  | "error"
  | "stalled"
  | "prompt"
  | "unhandled";

export interface TransportRef {
  type: "tmux" | "logfile" | "sqlite" | "pty";
  target: string;
  active?: boolean;
}

export interface Session {
  id: string;
  harness: Harness;
  label: string;
  cwd?: string;
  model?: string;
  agent?: string;
  startedAt: number;
  status: SessionStatus;
  attentionReason?: AttentionReason;
  lastActivityAt: number;
  lastEventAt: number;
  lastLine?: string;
  transports: TransportRef[];
  messageCount: number;
  meta: Record<string, unknown>;
}

export function formatAge(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 3_600_000)}h`;
}

export function age(s: Session, now = Date.now()): number {
  return Math.max(0, now - s.lastActivityAt);
}
