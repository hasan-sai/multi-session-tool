import { createAdapters } from "../adapters";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { SessionStore } from "../core/store";
import { Session } from "../core/session";
import { config } from "../core/config";
import { sortSessions, renderTable } from "../core/render";
import { linkSessions } from "../core/link";
import { filterOpen } from "../core/live";
import { scanLiveHarnesses } from "../adapters/process";
import { Runner } from "./runner";
import { startServer } from "./server";
import { Notifier } from "./notify";
import { EventsBridge } from "./events";
import { installHooks } from "./hooks";
import { launch } from "./launch";

const VERSION = "0.2.0";

function usage(): void {
  console.log(
    [
      "mst — multi-session agent dashboard",
      "",
      "Usage:",
      "  mst status [--json] [--url http://host:port]   List sessions once",
      "  mst daemon [--port N] [--interval N] [--host H]   Start the monitoring daemon",
      "  mst tui [--url ws://host:port/ws]   Start the dashboard UI",
      "  mst run <harness> [args...]         Launch a session in a tmux window",
      "  mst hooks install                   Install codex/claude hooks for exact events",
      "  mst help                            Show this help",
      "",
      "Env: MST_PORT, MST_POLL_INTERVAL_MS, MST_ACTIVE_MS, MST_IDLE_MS,",
      "     MST_DONE_MS, MST_STALLED_MS, MST_HORIZON_MS, MST_NOTIFY,",
      "     CODEX_SESSIONS_DIR, CLAUDE_CONFIG_DIR, OPENCODE_DB",
      "",
    ].join("\n")
  );
}

async function cmdStatus(argv: string[]): Promise<number> {
  const json = argv.includes("--json");
  const url = argString(argv, "--url");
  if (url) {
    const res = await fetch(`${url}/api/sessions`);
    const sessions = sortSessions((await res.json()) as Session[]);
    if (json) console.log(JSON.stringify(sessions, null, 2));
    else console.log(renderTable(sessions));
    return 0;
  }

  const adapters = createAdapters();
  const results = await Promise.all(adapters.map((a) => a.poll()));
  const linked = linkSessions(results.flatMap((r) => r.sessions));
  const sessions = sortSessions(filterOpen(linked, scanLiveHarnesses(), Date.now()));
  if (json) {
    console.log(JSON.stringify(sessions, null, 2));
    return 0;
  }
  console.log(renderTable(sessions));
  return 0;
}

function cmdDaemon(argv: string[]): Promise<number> {
  const port = argNum(argv, "--port", config.wsPort);
  const interval = argNum(argv, "--interval", config.pollIntervalMs);
  const host = argString(argv, "--host") ?? "127.0.0.1";

  const store = new SessionStore();
  const adapters = createAdapters();
  const runner = new Runner(store, adapters, interval);
  const bridge = new EventsBridge(store);
  startServer(store, port, VERSION, host, bridge, (id) => runner.markSeen(id));
  if ((process.env.MST_NOTIFY ?? "1") !== "0") {
    new Notifier(store);
  }
  runner.start();

  console.log(`[mst] poll interval ${interval}ms`);
  console.log(`[mst] press Ctrl-C to stop`);

  const shutdown = (): void => {
    runner.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  return new Promise(() => {});
}

export async function run(argv: string[]): Promise<void> {
  const cmd = argv[0] ?? "status";
  try {
    switch (cmd) {
      case "daemon":
      case "serve":
        await cmdDaemon(argv.slice(1));
        break;
      case "status":
      case "list":
      case "ls":
        process.exitCode = await cmdStatus(argv.slice(1));
        break;
      case "run":
        await launch(argv.slice(1));
        break;
      case "gui":
        launchGui();
        break;
      case "hooks":
        if (argv[1] === "install") installHooks();
        else console.log("Usage: mst hooks install");
        break;
      case "help":
      case "--help":
      case "-h":
        usage();
        break;
      default:
        usage();
        process.exitCode = 1;
    }
  } catch (err) {
    console.error(`[mst] error: ${(err as Error).message}`);
    process.exitCode = 1;
  }
}

function argNum(argv: string[], name: string, fallback: number): number {
  const i = argv.indexOf(name);
  if (i === -1 || i + 1 >= argv.length) return fallback;
  const n = Number(argv[i + 1]);
  return Number.isFinite(n) ? n : fallback;
}

function launchGui(): void {
  const bin = join(__dirname, "..", "..", "node_modules", ".bin", "electron");
  const entry = join(__dirname, "..", "gui", "main.js");
  const child = spawn(bin, [entry], { stdio: "ignore", detached: true });
  child.on("error", (err) => {
    console.error(`[mst] gui failed to launch: ${err.message}`);
  });
  child.unref();
}

function argString(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  if (i === -1 || i + 1 >= argv.length) return undefined;
  return argv[i + 1];
}

if (require.main === module) {
  void run(process.argv.slice(2));
}
