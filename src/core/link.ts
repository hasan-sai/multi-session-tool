import { Session } from "../core/session";

// Transcript-based sessions (logfile/sqlite) carry the rich state. tmux and
// process (pty) sessions are supplementary surface signals: merge them into
// the matching transcript session by harness+cwd, and keep unmatched
// supplementary sessions standalone (e.g. a normal-terminal codex that has no
// transcript yet is only visible through its process).
export function linkSessions(sessions: Session[]): Session[] {
  const primary = sessions.filter((s) =>
    s.transports.some((t) => t.type === "logfile" || t.type === "sqlite")
  );
  const supp = sessions.filter((s) =>
    s.transports.every((t) => t.type !== "logfile" && t.type !== "sqlite")
  );

  const byKey = new Map<string, Session[]>();
  for (const s of supp) {
    if (!s.cwd) continue;
    const key = `${s.harness}\u0000${s.cwd}`;
    const list = byKey.get(key) ?? [];
    list.push(s);
    byKey.set(key, list);
  }

  const result: Session[] = [];
  const usedSupp = new Set<Session>();

  for (const p of primary) {
    const candidates = p.cwd ? byKey.get(`${p.harness}\u0000${p.cwd}`) ?? [] : [];
    for (const c of candidates) {
      for (const t of c.transports) {
        if (!p.transports.some((x) => x.type === t.type && x.target === t.target)) {
          p.transports.push(t);
        }
      }
      p.lastActivityAt = Math.max(p.lastActivityAt, c.lastActivityAt);
      if (p.lastLine === undefined && c.lastLine) {
        p.lastLine = c.lastLine;
      }
      const isTmux = c.transports.some((t) => t.type === "tmux");
      if (
        isTmux &&
        c.status === "needs-attention" &&
        (p.status !== "needs-attention" ||
          p.attentionReason === "stalled")
      ) {
        p.status = c.status;
        p.attentionReason = c.attentionReason;
        p.lastLine = c.lastLine ?? p.lastLine;
      }
      // A live, actively-producing pane or process is ground truth: it beats a
      // transcript-only idle/unread/stalled guess, because long agent tasks can
      // stream no writes for minutes. Deliberate asks (ask-user) are kept. A
      // completed turn is the one exception: after a turn finishes, its surface
      // still looks "recently active", so an unread from a genuinely finished
      // turn must not be overridden back to running.
      if (
        c.status === "running" &&
        p.meta?.turnComplete !== true &&
        (p.status === "idle" ||
          p.status === "unknown" ||
          p.status === "unread" ||
          (p.status === "needs-attention" && p.attentionReason === "stalled"))
      ) {
        p.status = "running";
        p.attentionReason = undefined;
      }
      usedSupp.add(c);
    }
    result.push(p);
  }

  result.push(...supp.filter((s) => !usedSupp.has(s)));
  return result;
}
