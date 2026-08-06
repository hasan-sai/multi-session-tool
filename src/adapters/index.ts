import { Adapter } from "./adapter";
import { CodexAdapter } from "./codex";
import { ClaudeAdapter } from "./claude";
import { OpencodeAdapter } from "./opencode";
import { ProcessAdapter } from "./process";
import { TmuxAdapter } from "./tmux";

export function createAdapters(): Adapter[] {
  return [
    new TmuxAdapter(),
    new ProcessAdapter(),
    new CodexAdapter(),
    new ClaudeAdapter(),
    new OpencodeAdapter(),
  ];
}
