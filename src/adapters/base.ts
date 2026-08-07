import {
  readdirSync,
  statSync,
  openSync,
  closeSync,
  readSync,
} from "node:fs";
import { basename, join } from "node:path";
import { Session } from "../core/session";

export function walkFiles(
  root: string,
  ext: string,
  out: string[] = []
): string[] {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, ext, out);
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

export function mtimeMs(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

export class JsonlTailer {
  private offset = 0;
  private size = 0;
  private pending = "";

  constructor(private path: string) {
    try {
      this.size = statSync(path).size;
    } catch {
      this.size = 0;
    }
  }

  read(): { parsed: unknown[]; mtime: number | undefined } {
    const parsed: unknown[] = [];
    let mtime: number | undefined;
    try {
      const st = statSync(this.path);
      mtime = st.mtimeMs;
      if (st.size < this.size) {
        this.offset = 0;
        this.pending = "";
      }
      this.size = st.size;
      if (st.size <= this.offset) {
        return { parsed, mtime };
      }
      const fd = openSync(this.path, "r");
      const buf = Buffer.alloc(st.size - this.offset);
      try {
        let total = 0;
        while (total < buf.length) {
          const n = readSync(
            fd,
            buf,
            total,
            buf.length - total,
            this.offset + total
          );
          if (n <= 0) break;
          total += n;
        }
        this.offset += total;
      } finally {
        closeSync(fd);
      }
      const text = this.pending + buf.toString("utf8");
      const lines = text.split("\n");
      this.pending = text.endsWith("\n") ? "" : (lines.pop() as string);
      for (const line of lines) {
        if (line.trim() === "") continue;
        try {
          parsed.push(JSON.parse(line));
        } catch {
          // partial or corrupt line: skip
        }
      }
    } catch {
      // file gone or unreadable
    }
    return { parsed, mtime };
  }
}

export function projectLabel(cwd?: string): string | undefined {
  if (!cwd) return undefined;
  const name = basename(cwd);
  if (!name || name === "/") return undefined;
  return name;
}

// A live harness process carries its transcript session id in its command line
// (`codex resume <uuid>`, `opencode -s ses_...`, `claude -c <id>`). The process
// cwd and the transcript cwd can differ — `codex resume` is often launched from
// a parent directory — which would otherwise break cwd-based linking, so the id
// is the authoritative way to attach a tmux pane / pty to its transcript.
const HARNESS_SESSION_ID_RE: Record<Session["harness"], RegExp> = {
  codex: /(?:^|\s)resume\s+([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/,
  claude: /(?:^|\s)(?:-c|--continue|--resume)\s+([A-Za-z0-9_-]{6,})/,
  opencode: /(?:^|\s)-s\s+(ses_[A-Za-z0-9]+)/,
  generic: /(?!)/,
};

export function sessionIdFromCmdline(
  harness: Session["harness"],
  cmdline: string | undefined
): string | undefined {
  if (!cmdline) return undefined;
  const m = HARNESS_SESSION_ID_RE[harness].exec(cmdline);
  return m ? m[1] : undefined;
}

export function shortLine(text: string, max = 120): string {
  const one =
    text
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  if (one.length <= max) return one;
  return `${one.slice(0, max - 1)}…`;
}
