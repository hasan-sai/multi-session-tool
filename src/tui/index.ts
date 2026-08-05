import blessed from "blessed";
import { Session, SessionStatus, formatAge } from "../core/session";
import { sortSessions } from "../core/render";
import { DaemonClient } from "../api/client";
import { tmuxJump } from "../adapters/tmux";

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
  const screen = blessed.screen({
    smartCSR: true,
    title: "mst — multi-session agent dashboard",
  });

  const header = blessed.box({
    top: 0,
    left: 0,
    width: "100%",
    height: 1,
    style: { fg: "cyan" },
  });

  const list = blessed.list({
    top: 1,
    left: 0,
    width: "100%",
    height: "100%-6",
    keys: true,
    mouse: true,
    tags: true,
    interactive: true,
    style: {
      selected: { bg: "blue", fg: "white" },
    },
    border: { type: "line" },
  });

  const details = blessed.box({
    top: "100%-5",
    left: 0,
    width: "100%",
    height: 5,
    border: { type: "line" },
    tags: true,
    scrollable: true,
    alwaysScroll: true,
    content: "",
  });

  const footer = blessed.box({
    bottom: 0,
    left: 0,
    width: "100%",
    height: 1,
    style: { fg: "gray" },
    content: " ↑/↓ or j/k move · Enter jump to session · q quit",
  });

  screen.append(header);
  screen.append(list);
  screen.append(details);
  screen.append(footer);

  const sessions = new Map<string, Session>();
  let order: Session[] = [];
  let connected = false;

  const render = (): void => {
    const now = Date.now();
    order = sortSessions([...sessions.values()]);
    const attention = order.filter((s) => s.status === "needs-attention").length;
    const errors = order.filter((s) => s.status === "error").length;
    const unread = order.filter((s) => s.status === "unread").length;

    header.setContent(
      ` mst — ${order.length} session(s)  ·  ${order.filter((s) => s.status === "running").length} running  ·  ${attention} need attention  ·  ${errors} error  ·  ${unread} unread  ·  ${connected ? "daemon:connected" : "daemon:reconnecting"}`
    );

    const width = Math.max(10, (screen.cols || 120) - 4);
    const items = order.map((s) => {
      const color = STATUS_STYLE[s.status];
      const icon = STATUS_ICON[s.status];
      const reason = s.attentionReason ? ` [${s.attentionReason}]` : "";
      const statusText =
        s.status === "needs-attention" ? "NEEDS ATTENTION" : s.status;
      const ageText =
        s.status === "running" ? "now" : formatAge(now - s.lastActivityAt);
      const text = `${icon} ${statusText.padEnd(16)}${reason} ${s.harness.padEnd(8)} ${ageText.padStart(5)} ${String(s.messageCount).padStart(4)} ${s.label}`;
      const trimmed = text.length > width ? `${text.slice(0, width - 1)}…` : text;
      return `{${color}-fg}{bold}${trimmed}{/bold}{/${color}-fg}`;
    });

    const sel = selectedIndex();
    list.setItems(items.length > 0 ? items : ["{gray-fg}no sessions detected{/gray-fg}"]);
    if (items.length > 0) {
      list.select(Math.min(sel, items.length - 1));
    }

    showDetails(order[selectedIndex()]);
    screen.render();
  };

  const selectedIndex = (): number =>
    (list as unknown as { selected: number }).selected ?? 0;

  const showDetails = (s: Session | undefined): void => {
    if (!s) {
      details.setContent("");
      return;
    }
    const tmuxTarget = s.transports.find((t) => t.type === "tmux")?.target;
    const lines = [
      `{bold}${s.label}{/bold}  ·  ${s.harness}  ·  ${s.status}${s.attentionReason ? ` (${s.attentionReason})` : ""}  ·  started ${new Date(s.startedAt).toLocaleString()}`,
      s.cwd ? `cwd: ${s.cwd}` : "",
      s.lastLine ? `last: ${s.lastLine}` : "",
      tmuxTarget
        ? `tmux: ${tmuxTarget}  (Enter to jump)`
        : "no tmux target — transcripts only",
    ].filter((l) => l.length > 0);
    details.setContent(lines.join("\n"));
  };

  const jump = (): void => {
    const s = order[selectedIndex()];
    if (!s) return;
    client.markSeen(s.id);
    const tmuxTarget = s.transports.find((t) => t.type === "tmux")?.target;
    if (tmuxTarget) {
      tmuxJump(tmuxTarget);
      footer.setContent(" jumped to tmux target — q quit");
      screen.render();
    } else {
      footer.setContent(" no tmux target for this session — q quit");
      screen.render();
    }
  };

  list.on("select item", (_item: unknown, index: number) => {
    showDetails(order[index]);
    screen.render();
  });
  list.on("select", () => jump());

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

  screen.key(["j", "down"], () => list.down(1));
  screen.key(["k", "up"], () => list.up(1));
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
