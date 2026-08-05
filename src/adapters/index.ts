import { Adapter } from "./adapter";
import { CodexAdapter } from "./codex";
import { ClaudeAdapter } from "./claude";
import { OpencodeAdapter } from "./opencode";
import { TmuxAdapter } from "./tmux";

export function createAdapters(): Adapter[] {
  return [
    new TmuxAdapter(),
    new CodexAdapter(),
    new ClaudeAdapter(),
    new OpencodeAdapter(),
  ];
}
