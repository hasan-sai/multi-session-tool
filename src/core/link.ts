import { Session } from "../core/session";

// Transcript-based sessions (logfile/sqlite) carry the rich state. tmux and
// process (pty) sessions are supplementary surface signals: merge them into
// the transcript session that is actually hosting them, and keep unmatched
// supplementary sessions standalone (e.g. a normal-terminal codex that has no
// transcript yet is only visible through its process).
export function linkSessions(sessions: Session[]): Session[] {
  const primary = sessions.filter((s) =>
    s.transports.some((t) => t.type === "logfile" || t.type === "sqlite")
  );
  const supp = sessions.filter((s) =>
    s.transports.every((t) => t.type !== "logfile" && t.type !== "sqlite")
  );

  const byKey = (s: Session): string | null =>
    s.cwd ? `${s.harness}\u0000${s.cwd}` : null;

  const suppByKey = new Map<string, Session[]>();
  for (const s of supp) {
    const key = byKey(s);
    if (!key) continue;
    const list = suppByKey.get(key) ?? [];
    list.push(s);
    suppByKey.set(key, list);
  }

  const primaryByKey = new Map<string, Session[]>();
  for (const s of primary) {
    const key = byKey(s);
    if (!key) continue;
    const list = primaryByKey.get(key) ?? [];
    list.push(s);
    primaryByKey.set(key, list);
  }

  const used = new Set<Session>();

  // The harness process carries the transcript session id in its command line
  // (`codex resume <uuid>`, `opencode -s ses_...`). The process cwd and the
  // transcript cwd can differ, so the id is authoritative when it matches: fold
  // the supplementary signal into exactly that transcript regardless of cwd.
  const primaryById = new Map<string, Session>();
  for (const s of primary) {
    if (!primaryById.has(s.id)) primaryById.set(s.id, s);
  }

  for (const s of supp) {
    const linkedId = s.meta.linkedId as string | undefined;
    if (linkedId) {
      const host = primaryById.get(linkedId);
      if (host) {
        mergeSurface(host, s);
        used.add(s);
      }
    }
  }

  for (const [key, supps] of suppByKey) {
    const primaries = primaryByKey.get(key);
    if (!primaries || primaries.length === 0) continue;
    // A tmux pane (and the process running in it) hosts exactly one agent at a
    // time. Attach every supplementary signal for a harness+cwd to the single
    // most recently started transcript. Otherwise a stale, finished transcript
    // in the same project inherits the live pane's activity: it stays listed
    // as "fresh" forever, jumps to the same pane, and its unread status keeps
    // coming back because its lastActivityAt is dragged forward by the merge.
    const host = primaries.reduce((a, b) =>
      b.startedAt > a.startedAt ? b : a
    );
    for (const c of supps) {
      if (used.has(c)) continue;
      mergeSurface(host, c);
      used.add(c);
    }
  }

  const result = [...primary];
  result.push(...supp.filter((s) => !used.has(s)));
  return disambiguateLabels(result);
}

// Fold one supplementary surface session into its host transcript.
function mergeSurface(p: Session, c: Session): void {
  for (const t of c.transports) {
    if (!p.transports.some((x) => x.type === t.type && x.target === t.target)) {
      p.transports.push(t);
    }
  }
  p.lastActivityAt = Math.max(p.lastActivityAt, c.lastActivityAt);
  if (p.lastLine === undefined && c.lastLine) p.lastLine = c.lastLine;
  const isTmux = c.transports.some((t) => t.type === "tmux");

  // A prompt on the pane itself is ground truth that the harness is waiting on
  // the user, even if the transcript looks finished. Deliberate asks (ask-user)
  // from the transcript are kept.
  if (
    isTmux &&
    c.status === "needs-attention" &&
    (p.status !== "needs-attention" || p.attentionReason === "stalled")
  ) {
    p.status = c.status;
    p.attentionReason = c.attentionReason;
    p.lastLine = c.lastLine ?? p.lastLine;
  }

  // A live, actively-producing pane or process is ground truth: it beats a
  // transcript-only idle/unread/stalled guess, because long agent tasks can
  // stream no writes for minutes. A heuristic needs-attention (approval/ask)
  // from the transcript is only overridden when the pane itself proves the
  // harness is mid-work — the "Working"/"Running" marker, which the harness
  // never draws at the same time as its approval prompt. The 30s "recently
  // active" running buffer is weak and must not hide an approval wait. A
  // completed turn is the one exception to the overrides: after a turn
  // finishes its surface still looks "recently active", so an unread from a
  // genuinely finished turn must not be overridden back to running.
  if (c.status === "running" && p.meta?.turnComplete !== true) {
    const strong = c.meta?.working === true;
    const weakOk =
      p.status === "idle" ||
      p.status === "unknown" ||
      p.status === "unread" ||
      (p.status === "needs-attention" && p.attentionReason === "stalled");
    if (strong || weakOk) {
      p.status = "running";
      p.attentionReason = undefined;
    }
  }
}

// When a project hosts several sessions, label alone can't tell them apart
// (every codex rollout in a project reads as "<project>"). Suffix the start
// time so the duplicate-looking entries are distinguishable.
function disambiguateLabels(result: Session[]): Session[] {
  const byKey = new Map<string, Session[]>();
  for (const s of result) {
    if (!s.cwd) continue;
    const key = `${s.harness}\u0000${s.cwd}`;
    const list = byKey.get(key) ?? [];
    list.push(s);
    byKey.set(key, list);
  }
  for (const group of byKey.values()) {
    if (group.length < 2) continue;
    for (const s of group) {
      s.label = `${s.label} · ${fmtStart(s.startedAt)}`;
    }
  }
  return result;
}

function fmtStart(ms: number): string {
  const d = new Date(ms);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
