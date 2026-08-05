import { Session, SessionStatus, formatAge } from "./session";

const STATUS_ORDER: Record<SessionStatus, number> = {
  "needs-attention": 0,
  error: 1,
  running: 2,
  unread: 3,
  idle: 4,
  unknown: 5,
};

export function sortSessions(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => {
    const byStatus = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
    if (byStatus !== 0) return byStatus;
    return b.lastActivityAt - a.lastActivityAt;
  });
}

export interface TableOptions {
  width?: number;
}

export function renderTable(
  sessions: Session[],
  opts: TableOptions = {}
): string {
  const width = opts.width ?? process.stdout.columns ?? 120;
  const now = Date.now();
  const rows = sessions.map((s) => ({
    status: s.status,
    harness: s.harness,
    age: formatAge(now - s.lastActivityAt),
    msgs: String(s.messageCount),
    model: s.model ?? s.agent ?? "-",
    project: s.label,
    line: s.lastLine ?? "",
  }));

  const label = statusLabel(rows.map((r) => r.status));

  const cols = [
    { key: "status" as const, min: 16 },
    { key: "harness" as const, min: 8 },
    { key: "age" as const, min: 5 },
    { key: "msgs" as const, min: 4 },
    { key: "model" as const, min: 12 },
    { key: "project" as const, min: 16 },
    { key: "line" as const, min: 20 },
  ];

  const fixed = cols.reduce((acc, c) => acc + c.min, 0) + cols.length * 2;
  const leftover = Math.max(0, width - fixed);
  const line = cols.find((c) => c.key === "line");
  if (line) line.min += leftover;

  const header = cols
    .map((c) => c.key.toUpperCase().padEnd(c.min))
    .join("  ");

  const body = rows.map((r) =>
    cols.map((c) => padCell(r[c.key], c.min)).join("  ")
  );

  return [label, "", header, ...body].join("\n");
}

function padCell(text: string, min: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= min) return clean.padEnd(min);
  return `${clean.slice(0, min - 1)}…`;
}

function statusLabel(statuses: SessionStatus[]): string {
  const attention = statuses.filter((s) => s === "needs-attention").length;
  const errors = statuses.filter((s) => s === "error").length;
  const running = statuses.filter((s) => s === "running").length;
  const unread = statuses.filter((s) => s === "unread").length;
  const parts = [`${statuses.length} session(s)`];
  if (running > 0) parts.push(`${running} running`);
  if (attention > 0) parts.push(`${attention} NEED ATTENTION`);
  if (errors > 0) parts.push(`${errors} error`);
  if (unread > 0) parts.push(`${unread} unread`);
  return `== ${parts.join(" · ")} ==`;
}
