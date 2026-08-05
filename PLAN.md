# Multi-Session Tool (mst)

A team tool that watches every agent session you have open (codex, Claude Code,
opencode, ...) no matter where it runs, classifies whether it needs your
attention, and shows everything in a single dashboard.

## Problem

With multiple codex / claude / opencode sessions running in tmux panes, plain
terminals, and VS Code terminals, there is no way to know whether one is
blocked, waiting for an approval, or finished without cycling through every
window.

## Solution

A local **daemon** collects sessions through pluggable **harness adapters**,
runs each through an **attention state machine**, and streams updates to
frontends. Two frontends share one backend:

- `mst tui` — a dashboard that runs as a tmux window or standalone terminal.
- `mst gui` — a small always-on-top widget + tray icon (P2).

## Discovery strategy

We can't read another terminal's contents from outside. But every harness
persists data while running, so discovery is **harness-driven**, not
terminal-driven:

| Harness    | Data source                                     |
| ---------- | ----------------------------------------------- |
| codex      | `~/.codex/sessions/**/rollout-*.jsonl` (JSONL)  |
| Claude Code| `~/.claude/projects/**/<session>.jsonl` (JSONL) |
| opencode   | `~/.local/share/opencode/opencode.db` (SQLite)  |
| tmux       | `tmux list-panes` / `capture-pane` (P1)         |
| any        | `mst run <cmd>` PTY wrapper (P2)                |

This covers tmux, plain terminals, and VS Code terminals uniformly.

## "Needs attention" detection

Three layered signals, best to fallback:

1. **Hooks (ground truth, P1):** codex and Claude Code support hooks
   (`PreToolUse`, `Stop`, `Notification`). A hook pings the daemon exactly when
   a session blocks on an approval or waits for input.
2. **Transcript heuristics:** a pending turn that stalled, an agent message
   requesting user input (`ask-user` / ends with `?`), or error markers.
3. **tmux adapter (P1):** pane silent + last visible line matches prompt
   patterns (`Allow?`, `(y/n)`, `Continue`, `>`, ...).

## Session model

```ts
type Harness = "codex" | "claude" | "opencode" | "generic";
type SessionStatus = "running" | "needs-attention" | "idle" | "error" | "done" | "unknown";
type AttentionReason = "ask-user" | "approval" | "error" | "stalled" | "prompt" | "unhandled";

interface Session {
  id: string;
  harness: Harness;
  label: string;          // project dir basename or short id
  cwd?: string;
  model?: string;
  agent?: string;
  startedAt: number;
  status: SessionStatus;
  attentionReason?: AttentionReason;
  lastActivityAt: number; // last data write
  lastEventAt: number;    // last meaningful agent/user event
  lastLine?: string;      // preview of last message
  transports: TransportRef[];
  messageCount: number;
  meta: Record<string, unknown>;
}
```

## Adapter interface (extension point)

```ts
interface Adapter {
  readonly name: string;
  readonly harness: Harness;
  poll(): Promise<AdapterResult>;   // full current view; adapters cache offsets/state
}
```

New harness = new adapter file. v1: codex, claude, opencode. Next: tmux (P1),
then aider / gemini-cli / cursor / npx-mcp.

## Repo layout

```
src/
  core/        Session model, config, attention state machine, store, link
  adapters/    adapter.ts, base helpers, codex.ts, claude.ts, opencode.ts, tmux.ts
  api/         WS message types + client used by frontends
  daemon/      CLI (mst), poll runner, WS server, events bridge, hooks, launch, notify
  tui/         blessed dashboard
  gui/         Electron main + preload
gui/           Electron renderer (index.html)
```

Node >= 22 + TypeScript. `node:sqlite` (built-in) for opencode. `ws` for the
event bus, `blessed` for the TUI, `electron` for the desktop widget.

## Status

- **P0 (done):** daemon + transcript adapters (codex, claude, opencode),
  attention detection, `mst status` CLI, `mst tui` dashboard.
- **P1 (done):** tmux adapter (live capture, silence, prompt detection),
  transcript↔tmux linking + jump-to-session, hooks bridge + `mst hooks install`,
  desktop notifications, `mst run` tmux launcher.
- **P2 (in progress):** Electron GUI (tray + always-on-top widget), remote mode
  (`daemon --host`, `tui --url`, `status --url`). Next: VS Code extension,
  `mst run` PTY tee, more harnesses.

## Known tradeoffs

- VS Code terminal contents stay unreadable externally — transcripts/hooks
  cover state; a VS Code extension later adds live text + jump.
- Transcript formats are harness-internal — parsing is isolated per adapter so
  a format bump breaks only one file.
- Attention heuristics can false-positive — hooks are ground truth and every
  session gets a snooze action.
