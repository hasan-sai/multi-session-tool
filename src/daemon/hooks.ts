import { homedir } from "node:os";
import { join } from "node:path";
import {
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";

function hookBin(): string {
  return join(__dirname, "hook.js");
}

function backupIfPresent(file: string): void {
  if (!existsSync(file)) return;
  const backup = `${file}.mst-backup-${Date.now()}`;
  renameSync(file, backup);
  console.log(`[mst] existing file backed up to ${backup}`);
}

export function installHooks(): void {
  installCodexHooks();
  installClaudeHooks();
  console.log("[mst] hooks installed. Start the daemon, then restart your agent sessions.");
}

function installCodexHooks(): void {
  const dir = process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const file = join(dir, "hooks.json");
  mkdirSync(dir, { recursive: true });
  const bin = hookBin();

  const config = {
    Stop: [
      {
        hooks: [
          {
            type: "command",
            command: `node ${bin} codex stop`,
            timeout: { seconds: 2 },
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: "Bash",
        hooks: [
          {
            type: "command",
            command: `node ${bin} codex post-tool-use`,
            timeout: { seconds: 2 },
          },
        ],
      },
    ],
  };

  const existing = existsSync(file) ? readFileSync(file, "utf8") : "";
  let merged;
  if (existing.trim()) {
    try {
      merged = mergeHooks(JSON.parse(existing) as Record<string, unknown>, config);
    } catch {
      backupIfPresent(file);
      merged = config;
    }
  } else {
    merged = config;
  }

  writeFileSync(file, JSON.stringify(merged, null, 2) + "\n");
  console.log(`[mst] wrote ${file}`);
}

function installClaudeHooks(): void {
  const dir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const file = join(dir, "settings.json");
  mkdirSync(dir, { recursive: true });
  const bin = hookBin();

  const hookBlock = {
    Stop: [
      { hooks: [{ type: "command", command: `node ${bin} claude stop` }] },
    ],
    Notification: [
      {
        hooks: [
          {
            type: "command",
            command: `node ${bin} claude notification`,
          },
        ],
      },
    ],
  };

  let settings: Record<string, unknown>;
  if (existsSync(file)) {
    try {
      settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      backupIfPresent(file);
      settings = {};
    }
  } else {
    settings = {};
  }
  const hooks = (settings["hooks"] as Record<string, unknown>) ?? {};
  settings["hooks"] = mergeHooks(hooks, hookBlock);

  writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  console.log(`[mst] wrote ${file}`);
}

function mergeHooks(
  existing: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const merged = { ...existing };
  for (const [event, blocks] of Object.entries(incoming)) {
    const current = (merged[event] as unknown[]) ?? [];
    merged[event] = [...current, ...(blocks as unknown[])];
  }
  return merged;
}
