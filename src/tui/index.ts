import blessed from "blessed";
import { Session, SessionStatus, formatAge } from "../core/session";
import { sortSessions } from "../core/render";
import { DaemonClient } from "../api/client";
import { jumpToSession } from "../adapters/jump";
import { focusTmuxTerminal } from "../adapters/focus";

const STATUS_STYLE: Record<SessionStatus, string> = {
  running: "green",
  "needs-attention": "yellow",
  idle: "gray",
  error: "red",
  unread: "cyan",
  unknown: "white",
};

const STATUS_ICON: Record<SessionStatus, string> = {
  running: "●",
  "needs-attention": "▲",
  idle: "○",
  error: "✗",
  unread: "◆",
  unknown: "?",
};

const STATUS_TEXT: Record<SessionStatus, string> = {
  running: "WORKING",
  "needs-attention": "ATTENTION",
  idle: "OPEN",
  error: "ERROR",
  unread: "UNREAD",
  unknown: "UNKNOWN",
};

// Selection is a light-grey highlight bar with dark text; the state cell keeps
// its own status colour so it stays visible on the selected row.
const SELECT_BG = 253;
const SELECT_FG = 235;

function argUrl(argv: string[]): string | undefined {
  const i = argv.indexOf("--url");
  if (i === -1 || i + 1 >= argv.length) return undefined;
  return argv[i + 1];
}

// Builds a box-drawing table of sessions. `order` is the (possibly windowed)
// list of sessions, `sel` the index of the selected row within that list.
function buildTable(
  order: Session[],
  sel: number,
  now: number,
  width: number,
  title: string
): string[] {
  const W = Math.max(28, width);
  const harnesses = order.map((s) => s.harness.toUpperCase());
  const labels = order.map((s) => s.label);
  const states = order.map(
    (s) => `${STATUS_ICON[s.status]} ${STATUS_TEXT[s.status]}`
  );
  const ages = order.map((s) =>
    s.status === "running" ? "now" : formatAge(now - s.lastActivityAt)
  );

  const w0 = Math.max(7, ...harnesses.map((x) => x.length));
  const w2 = Math.max(5, ...states.map((x) => x.length));
  const w3 = Math.max(3, ...ages.map((x) => x.length));
  const w1 = Math.max(7, W - w0 - w2 - w3 - 13);

  const fit = (s: string, w: number): string =>
    s.length > w ? `${s.slice(0, Math.max(1, w - 1))}…` : s.padEnd(w);

  const midRule =
    `─`.repeat(w0) +
    `─┼─` +
    `─`.repeat(w1) +
    `─┼─` +
    `─`.repeat(w2) +
    `─┼─` +
    `─`.repeat(w3);
  const bottomRule =
    `─`.repeat(w0) +
    `─┴─` +
    `─`.repeat(w1) +
    `─┴─` +
    `─`.repeat(w2) +
    `─┴─` +
    `─`.repeat(w3);

  const lines: string[] = [];
  lines.push(`{245-fg}┌─${title}${"─".repeat(Math.max(0, W - title.length - 3))}┐{/245-fg}`);
  lines.push(
    `{247-fg}│ ${fit("HARNESS", w0)} │ ${fit("SESSION", w1)} │ ${fit("STATE", w2)} │ ${fit("AGE", w3)} │{/247-fg}`
  );
  lines.push(`{245-fg}├─${midRule}─┤{/245-fg}`);

  if (order.length === 0) {
    lines.push(
      `│ ${" ".repeat(w0)} │ {245-fg}${fit("no sessions detected", w1)}{/245-fg} │ ${" ".repeat(w2)} │ ${" ".repeat(w3)} │`
    );
  } else {
    order.forEach((s, i) => {
      const color = STATUS_STYLE[s.status];
      const isSel = i === sel;
      const base = isSel ? `${SELECT_FG}` : "245";
      const labelFg = isSel ? `${SELECT_FG}` : "255";
      const row =
        `│ {${base}-fg}${fit(harnesses[i], w0)}{/${base}-fg}` +
        ` │ {${labelFg}-fg}${fit(labels[i], w1)}{/${labelFg}-fg}` +
        ` │ {${color}-fg}${fit(states[i], w2)}{/${color}-fg}` +
        ` │ {${base}-fg}${fit(ages[i], w3)}{/${base}-fg} │`;
      lines.push(
        isSel
          ? `{${SELECT_FG}-fg}{${SELECT_BG}-bg}${row}{/${SELECT_BG}-bg}{/${SELECT_FG}-fg}`
          : row
      );
      if (i < order.length - 1) lines.push(`{245-fg}├─${midRule}─┤{/245-fg}`);
    });
  }

  lines.push(`{245-fg}└─${bottomRule}─┘{/245-fg}`);
  return lines;
}

export function main(): void {
  const url = argUrl(process.argv.slice(2));
  const PAL = {
    bg: 233, // near-black panel background
    border: 240, // visible grey border
    text: 252, // near-white body text
    dim: 245, // muted text
  };

  const screen = blessed.screen({
    smartCSR: true,
    term: "xterm-256color",
    forceUnicode: true,
    title: "mst — multi-session agent dashboard",
  });
  // Use real UTF-8 box-drawing instead of DEC special graphics so the table
  // borders survive every terminal (and clipboard captures) intact.
  const prog = screen.program as unknown as { tput?: { brokenACS?: boolean } };
  if (prog.tput) prog.tput.brokenACS = true;

  // Full-screen background so no terminal theme ever shows through.
  const backdrop = blessed.box({
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    style: { bg: PAL.bg } as never,
  });

  const header = blessed.box({
    top: 0,
    left: 0,
    width: "100%",
    height: 1,
    tags: true,
    style: { fg: "cyan", bg: PAL.bg } as never,
  });

  const table = blessed.box({
    top: 1,
    left: 0,
    width: "42%",
    height: "100%-2",
    tags: true,
    mouse: true,
    wrap: false,
    style: { fg: PAL.text, bg: PAL.bg } as never,
  });

  const separator = blessed.box({
    top: 1,
    left: "42%",
    width: 1,
    height: "100%-2",
    style: { bg: PAL.border } as never,
  });

  const details = blessed.box({
    top: 1,
    left: "43%",
    width: "57%",
    height: "100%-2",
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    content: "",
    style: { fg: PAL.text, bg: PAL.bg } as never,
  });

  const footer = blessed.box({
    bottom: 0,
    left: 0,
    width: "100%",
    height: 1,
    style: { fg: PAL.dim, bg: PAL.bg } as never,
    content: " ↑/↓ j/k move · Enter jump to session · q quit",
  });

  screen.append(backdrop);
  screen.append(header);
  screen.append(table);
  screen.append(separator);
  screen.append(details);
  screen.append(footer);

  const sessions = new Map<string, Session>();
  let order: Session[] = [];
  let connected = false;
  let sel = 0;
  let viewTop = 0;

  const render = (): void => {
    const now = Date.now();
    order = sortSessions([...sessions.values()]);
    if (sel >= order.length) sel = Math.max(0, order.length - 1);

    const running = order.filter((s) => s.status === "running").length;
    const attention = order.filter((s) => s.status === "needs-attention").length;
    const errors = order.filter((s) => s.status === "error").length;
    const unread = order.filter((s) => s.status === "unread").length;

    header.setContent(
      ` {cyan-fg}●{/cyan-fg} {bold}mst{/bold}   ${order.length} session${order.length === 1 ? "" : "s"}  ·  {green-fg}${running} running{/green-fg}  ·  {yellow-fg}${attention} attention{/yellow-fg}  ·  {cyan-fg}${unread} unread{/cyan-fg}  ·  {red-fg}${errors} error{/red-fg}  ·  ${connected ? "{green-fg}● daemon{/green-fg}" : "{red-fg}● reconnecting{/red-fg}"}`
    );

    const W = Math.floor((Number(screen.cols) || 120) * 0.42);
    const H = Number(screen.height) || 24;
    const tableH = Math.max(4, H - 2);
    table.width = W;
    table.height = tableH;

    const maxRows = Math.max(1, Math.floor((tableH - 3) / 2));
    let view: Session[];
    let title: string;
    if (order.length > maxRows) {
      if (sel < viewTop) viewTop = sel;
      else if (sel >= viewTop + maxRows) viewTop = sel - maxRows + 1;
      view = order.slice(viewTop, viewTop + maxRows);
      const shown = view.length;
      const to = viewTop + shown;
      title =
        shown === order.length
          ? ` SESSIONS · ${order.length} `
          : ` SESSIONS · ${viewTop + 1}–${to} of ${order.length} `;
    } else {
      viewTop = 0;
      view = order;
      title = ` SESSIONS · ${order.length} `;
    }

    table.setContent(buildTable(view, sel - viewTop, now, W, title).join("\n"));

    showDetails(order[sel]);
    screen.render();
  };

  const showDetails = (s: Session | undefined): void => {
    if (!s) {
      details.setContent(
        `\n  {245-fg}{bold}no session selected{/bold}{/245-fg}\n\n  {245-fg}waiting for sessions to appear…{/245-fg}`
      );
      return;
    }
    const color = STATUS_STYLE[s.status];
    const icon = STATUS_ICON[s.status];
    const now = Date.now();
    const tmuxTarget = s.transports.find((t) => t.type === "tmux")?.target;
    const lines = [
      `{${color}-fg}${icon}{/${color}-fg}  {bold}${s.label}{/bold}   {245-fg}${s.harness}{/245-fg}${s.model ? `  ${s.model}` : ""}`,
      "",
      `  {bold}status{/bold}       {${color}-fg}${s.status}{/${color}-fg}${s.attentionReason ? `  ({yellow-fg}${s.attentionReason}{/yellow-fg})` : ""}`,
      `  {bold}started{/bold}      ${new Date(s.startedAt).toLocaleString()}`,
      `  {bold}activity{/bold}     ${formatAge(Math.max(0, now - s.lastActivityAt))} ago`,
      `  {bold}messages{/bold}     ${s.messageCount}`,
      s.cwd ? `  {bold}cwd{/bold}         ${s.cwd}` : "",
      s.lastLine ? `  {bold}last{/bold}        ${s.lastLine}` : "",
      tmuxTarget
        ? `  {bold}tmux{/bold}        {cyan-fg}${tmuxTarget}{/cyan-fg}   (Enter to jump)`
        : `  {bold}jump{/bold}         {green-fg}resume in new terminal{/green-fg}   (Enter to jump)`,
    ].filter((l) => l.length > 0);
    details.setContent(lines.join("\n"));
  };

  const move = (d: number): void => {
    if (order.length === 0) return;
    sel = Math.max(0, Math.min(order.length - 1, sel + d));
    render();
  };

  const jump = (): void => {
    const s = order[sel];
    if (!s) return;
    client.markSeen(s.id);
    const res = jumpToSession(s);
    if (res.kind === "tmux" && res.detail) {
      // Best-effort: raise the terminal window hosting this session's tmux
      // client (no-op when already visible; needs the mst-window-focus GNOME
      // extension on Wayland, falls back to X11 tools where available).
      void focusTmuxTerminal(res.detail);
    }
    footer.setContent(
      res.kind === "tmux"
        ? ` jumped to {cyan-fg}${res.detail}{/cyan-fg} — q quit`
        : res.kind === "resume"
          ? ` {green-fg}resumed ${s.harness}{/green-fg} in a new terminal — q quit`
          : res.kind === "attach"
            ? ` {green-fg}opened ${s.harness}{/green-fg} in a new terminal (${s.cwd ?? ""}) — q quit`
            : ` no jump target for this session · q quit`
    );
    screen.render();
  };

  table.on("wheelup", () => move(-1));
  table.on("wheeldown", () => move(1));
  table.on("click", (data: { x: number; y: number }) => {
    const pos = (table as unknown as { lpos?: { yi: number } }).lpos;
    if (!pos) return;
    const i = Math.floor((data.y - pos.yi - 4) / 2);
    const target = viewTop + i;
    if (target >= 0 && target < order.length) {
      sel = target;
      render();
    }
  });

  const client = new DaemonClient({ url });
  client.on("snapshot", (list2: Session[]) => {
    const incoming = new Set(list2.map((s) => s.id));
    for (const id of [...sessions.keys()]) {
      if (!incoming.has(id)) sessions.delete(id);
    }
    for (const s of list2) sessions.set(s.id, s);
    render();
  });
  client.on("session:update", (s: Session) => {
    sessions.set(s.id, s);
    render();
  });
  client.on("session:remove", (id: string) => {
    sessions.delete(id);
    render();
  });
  client.on("open", () => {
    connected = true;
    render();
  });
  client.on("close", () => {
    connected = false;
    render();
  });
  client.connect();

  setInterval(render, 1000);
  screen.on("resize", render);

  screen.key(["j", "down"], () => move(1));
  screen.key(["k", "up"], () => move(-1));
  screen.key(["enter"], () => jump());
  screen.key(["q", "C-c"], () => {
    client.close();
    screen.destroy();
    process.exit(0);
  });

  render();
  screen.render();
}

export function run(): void {
  main();
}

if (require.main === module) {
  main();
}
