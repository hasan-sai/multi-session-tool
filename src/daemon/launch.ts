import { basename } from "node:path";
import { spawn } from "node:child_process";
import { run } from "../adapters/tmux";
import { shortLine } from "../adapters/base";

export function launchUsage(): string {
  return [
    "Usage: mst run <harness> [args...]",
    "       mst run --bin <command...>",
    "",
    "Launches an agent session in its own tmux window named 'mst-<project>'.",
    "If tmux is unavailable the command runs directly.",
  ].join("\n");
}

export async function launch(argv: string[]): Promise<void> {
  const binIdx = argv.indexOf("--bin");
  let bin: string;
  let rest: string[];

  if (binIdx !== -1) {
    bin = argv[binIdx + 1] ?? "";
    rest = argv.slice(binIdx + 2);
  } else {
    bin = argv[0] ?? "";
    rest = argv.slice(1);
  }

  if (!bin) {
    console.log(launchUsage());
    return;
  }

  const cwd = process.cwd();
  const label = shortLine(basename(cwd) || "session", 30);

  const tmux = await hasTmux();
  if (tmux) {
    const argsStr = rest.length > 0 ? ` ${rest.map(quote).join(" ")}` : "";
    const cmdline = `cd ${quote(cwd)}; exec ${bin}${argsStr}`;
    const target = `mst-${label}`;
    try {
      await run("tmux", [
        "new-window",
        "-P",
        "-n",
        target,
        cmdline,
      ]);
      console.log(`[mst] launched ${bin} in tmux window '${target}' (cwd ${cwd})`);
      return;
    } catch {
      console.log("[mst] tmux window failed, falling back to direct run");
    }
  }

  const child = spawn(bin, rest, { stdio: "inherit", cwd });
  console.log(`[mst] launched ${bin} in cwd ${cwd} (pid ${child.pid ?? "?"})`);
}

function quote(s: string): string {
  return /[\s'"$]/.test(s) ? `'${s.replace(/'/g, `'\\''`)}'` : s;
}

async function hasTmux(): Promise<boolean> {
  try {
    await run("tmux", ["-V"]);
    return true;
  } catch {
    return false;
  }
}
