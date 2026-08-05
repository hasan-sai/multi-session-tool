import { Session } from "../core/session";

export function linkSessions(sessions: Session[]): Session[] {
  const tmuxSessions = sessions.filter((s) =>
    s.transports.some((t) => t.type === "tmux")
  );
  const rest = sessions.filter((s) =>
    s.transports.every((t) => t.type !== "tmux")
  );

  const result: Session[] = [];
  const matched = new Set<Session>();

  for (const t of tmuxSessions) {
    const match = rest.find(
      (r) =>
        r.harness === t.harness &&
        r.cwd !== undefined &&
        t.cwd !== undefined &&
        r.cwd === t.cwd
    );
    if (match) {
      match.transports.push(...t.transports);
      match.lastActivityAt = Math.max(match.lastActivityAt, t.lastActivityAt);
      if (match.lastLine === undefined && t.lastLine) {
        match.lastLine = t.lastLine;
      }
      if (
        t.status === "needs-attention" &&
        (match.status !== "needs-attention" ||
          match.attentionReason === "stalled")
      ) {
        match.status = t.status;
        match.attentionReason = t.attentionReason;
        match.lastLine = t.lastLine ?? match.lastLine;
      }
      // A live, actively-producing tmux pane is ground truth for that session:
      // it beats a transcript-only idle/unread/stalled guess, because long
      // agent tasks can stream no pane writes and no transcript writes for
      // minutes. Deliberate asks (ask-user) are kept. A completed turn is the
      // one exception: after opencode finishes, its pane still looks "recently
      // active" for the activeMs window, so an unread from a genuinely finished
      // turn must not be overridden back to running.
      if (
        t.status === "running" &&
        match.meta?.turnComplete !== true &&
        (match.status === "idle" ||
          match.status === "unknown" ||
          match.status === "unread" ||
          (match.status === "needs-attention" && match.attentionReason === "stalled"))
      ) {
        match.status = "running";
        match.attentionReason = undefined;
      }
      matched.add(match);
      result.push(match);
    } else {
      result.push(t);
    }
  }

  result.push(...rest.filter((r) => !matched.has(r)));
  return result;
}
