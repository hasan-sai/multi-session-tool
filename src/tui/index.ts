import blessed from "blessed";
import { Session, SessionStatus, formatAge } from "../core/session";
import { sortSessions } from "../core/render";
import { DaemonClient } from "../api/client";
import { jumpToSession } from "../adapters/jump";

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
  unread: "◎",
  unknown: "?",
};

function argUrl(argv: string[]): string | undefined {
  const i = argv.indexOf("--url");
  if (i === -1 || i + 1 >= argv.length) return undefined;
  return argv[i + 1];
}

export function main(): void {
  const url = argUrl(process.argv.slice(2));
  const PAL = {
    bg: 233, // near-black panel background
    selectBg: 33, // bright blue for the selected row
    border: 240, // visible grey border
    focusBorder: 39, // bright cyan border when focused
    text: 252, // near-white body text
    dim: 245, // muted text
    black: 0,
  };

  const screen = blessed.screen({
    smartCSR: true,
    term: "xterm-256color",
    title: "mst — multi-session agent dashboard",
  });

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

  const headerRule = blessed.box({
    top: 1,
    left: 0,
    width: "100%",
    height: 1,
    style: { bg: PAL.border } as never,
  });

  const sidebar = blessed.list({
    top: 2,
    left: 0,
    width: "42%",
    height: "100%-3",
    mouse: true,
    tags: true,
    interactive: true,
    scrollbar: { ch: "│", style: { bg: PAL.bg } },
    style: {
      selected: { bg: PAL.selectBg, fg: "white", bold: true },
      fg: PAL.text,
      bg: PAL.bg,
    } as never,
  });

  const separator = blessed.box({
    top: 2,
    left: "42%",
    width: 1,
    height: "100%-3",
    style: { bg: PAL.border } as never,
  });

  const details = blessed.box({
    top: 2,
    left: "43%",
    width: "57%",
    height: "100%-3",
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    content: "",
    style: {
      fg: PAL.text,
      bg: PAL.bg,
    } as never,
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
  screen.append(headerRule);
  screen.append(sidebar);
  screen.append(separator);
  screen.append(details);
  screen.append(footer);

  const sessions = new Map<string, Session>();
  let order: Session[] = [];
  let connected = false;

  const render = (): void => {
    const now = Date.now();
    order = sortSessions([...sessions.values()]);
    const running = order.filter((s) => s.status === "running").length;
    const attention = order.filter((s) => s.status === "needs-attention").length;
    const errors = order.filter((s) => s.status === "error").length;
    const unread = order.filter((s) => s.status === "unread").length;

    header.setContent(
      ` {cyan-fg}●{/cyan-fg} {bold}mst{/bold}   ${order.length} session${order.length === 1 ? "" : "s"}  ·  {green-fg}${running} running{/green-fg}  ·  {yellow-fg}${attention} attention{/yellow-fg}  ·  {cyan-fg}${unread} unread{/cyan-fg}  ·  {red-fg}${errors} error{/red-fg}  ·  ${connected ? "{green-fg}● daemon{/green-fg}" : "{red-fg}● reconnecting{/red-fg}"}`
    );

    const innerWidth = Math.max(20, Math.floor((screen.cols || 120) * 0.42) - 3);
    const items = order.map((s) => {
      const color = STATUS_STYLE[s.status];
      const icon = STATUS_ICON[s.status];
      const age = s.status === "running" ? "now" : formatAge(now - s.lastActivityAt);
      const meta = `${age.padStart(5)}  ${String(s.messageCount).padStart(3)}`;
      const label = `${s.harness.padEnd(10)}${s.label}`;
      const pad = Math.max(0, innerWidth - icon.length - label.length - meta.length - 4);
      const row = `${icon} ${label}${" ".repeat(pad)}${meta}`;
      return `{${color}-fg}{bold}${row}{/bold}{/${color}-fg}`;
    });

    const sel = selectedIndex();
    sidebar.setItems(items.length > 0 ? items : ["{245-fg}no sessions detected{/245-fg}"]);
    if (items.length > 0) {
      sidebar.select(Math.min(sel, items.length - 1));
    }

    showDetails(order[selectedIndex()]);
    screen.render();
  };

  const selectedIndex = (): number =>
    (sidebar as unknown as { selected: number }).selected ?? 0;

  const showDetails = (s: Session | undefined): void => {
    if (!s) {
      details.setContent(
        `\n\n  {245-fg}{bold}no session selected{/bold}{/245-fg}\n\n  {245-fg}waiting for sessions to appear…{/245-fg}`
      );
      return;
    }
    const color = STATUS_STYLE[s.status];
    const icon = STATUS_ICON[s.status];
    const now = Date.now();
    const tmuxTarget = s.transports.find((t) => t.type === "tmux")?.target;
    const lines = [
      "",
      `  {${color}-fg}${icon}{/${color}-fg}  {bold}${s.label}{/bold}   {245-fg}${s.harness}{/245-fg}${s.model ? `  ${s.model}` : ""}`,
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

  const jump = (): void => {
    const s = order[selectedIndex()];
    if (!s) return;
    client.markSeen(s.id);
    const res = jumpToSession(s);
    footer.setContent(
      res.kind === "tmux"
        ? ` jumped to {cyan-fg}${res.detail}{/cyan-fg} — Enter again to focus · q quit`
        : res.kind === "resume"
          ? ` {green-fg}resumed ${s.harness}{/green-fg} in a new terminal — q quit`
          : res.kind === "attach"
            ? ` {green-fg}opened ${s.harness}{/green-fg} in a new terminal (${s.cwd ?? ""}) — q quit`
            : ` no jump target for this session · q quit`
    );
    screen.render();
  };

  sidebar.on("select item", (_item: unknown, index: number) => {
    showDetails(order[index]);
    screen.render();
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

  screen.key(["j", "down"], () => sidebar.down(1));
  screen.key(["k", "up"], () => sidebar.up(1));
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
