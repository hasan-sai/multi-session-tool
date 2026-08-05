# mst — Multi-Session Agent Dashboard

Track every codex / Claude Code / opencode session you have running — in tmux,
plain terminals, or VS Code terminals — and spot the ones that need your
attention without cycling through every window.

## Quick start

```bash
npm install
npm run build

mst daemon            # start the monitor (background it: nohup mst daemon &)
mst tui               # full-screen dashboard in another terminal
mst gui               # small always-on-top widget + tray icon (Electron)
```

| Command | What it does |
| --- | --- |
| `mst status` | One-shot table of all sessions |
| `mst daemon [--port N] [--host H]` | Polls adapters, serves REST/WS |
| `mst tui [--url ws://host:port/ws]` | Interactive dashboard; Enter jumps to a session (tmux) |
| `mst gui` | Desktop widget (always-on-top), click a session to jump |
| `mst run <harness> [args...]` | Launch a session in its own tmux window |
| `mst hooks install` | Wire codex/claude hooks for exact attention events |
| `mst status --url http://host:port` | Read a remote daemon |

## What "needs attention" means

Sessions are classified `running` / `needs-attention` / `error` / `unread` /
`idle`. Only **active** sessions are listed — ones with a live tmux pane, a
running harness process, or activity in the last few minutes. Old sessions that
aren't open anywhere are dropped automatically.

- `running` — the agent is actively working.
- `needs-attention` — blocked on you (approval, question, stalled mid-turn).
- `error` — agent error markers or error events.
- `unread` — agent finished a turn/task; you haven't replied or looked.
- `idle` — open but quiet.

Signals, best to fallback:

1. **Hooks** (`mst hooks install`) — the harness itself reports when it blocks
   on an approval or finishes a turn.
2. **Transcripts** — a pending turn that stalled, an agent message requesting
   input (`ask-user`, trailing `?`), or error markers.
3. **tmux live capture** — a pane that went silent with a prompt on screen
   (`Allow?`, `(y/n)`, `Continue`, …).

## How it works

```
                ┌─────────────────────── mst daemon ───────────────────────┐
 codex  ───────▶│  adapters: tmux · codex · claude · opencode             │
 claude ───────▶│  └─ attention state machine → SessionStore ──▶ WS/REST  │◀── mst tui
 opencode ─────▶│  hooks bridge (POST /api/events) · notifications       │◀── mst gui
                └─────────────────────────────────────────────────────────┘
```

Discovery is harness-driven, not terminal-driven: codex and Claude Code write
JSONL transcripts, opencode writes SQLite (`node:sqlite`, no native deps), and
tmux panes are captured live. New harnesses = a new file in `src/adapters/`.

## Configuration

Env vars: `MST_PORT` (default 37890), `MST_POLL_INTERVAL_MS`, `MST_ACTIVE_MS`
(30s), `MST_IDLE_MS` (60s), `MST_DONE_MS` (15m), `MST_STALLED_MS` (5m),
`MST_HORIZON_MS` (4h discovery window), `MST_OPEN_GRACE_MS` (5m — how long a
session stays listed after its last activity), `MST_REMOVE_GRACE_MS` (30s —
how fast vanished sessions leave the list), `MST_NOTIFY_FRESH_MS` (30m — only
notify for fresh blockers), `MST_NOTIFY_DELAY_MS` (60s — notify only after a
session is blocked for this long continuously, so flickering sessions don't
spam), `MST_NOTIFY=0` disables desktop notifications,
`CODEX_SESSIONS_DIR`, `CLAUDE_CONFIG_DIR`, `OPENCODE_DB`.

## Development

```bash
npm test        # typecheck + unit tests (node:test)
npm run build   # tsc -> dist/
npm run dev:tui # run the dashboard with tsx
```

If `npm install` blocks electron's postinstall (npm `allow-scripts` policy),
install the GUI manually:

```bash
curl -L -o /tmp/e.zip https://github.com/electron/electron/releases/download/v33.4.11/electron-v33.4.11-linux-x64.zip
rm -rf node_modules/electron/dist && mkdir -p node_modules/electron/dist
unzip -q /tmp/e.zip -d node_modules/electron/dist
printf 'electron' > node_modules/electron/path.txt
```

## Roadmap

P0 done: daemon, transcript adapters, attention detection, `mst status`,
`mst tui`. P1 done: tmux live capture + jump, hooks bridge + install, desktop
notifications, `mst run`. P2 in progress: Electron GUI, remote mode. Next:
VS Code extension, `mst run` PTY tee for non-tmux hosts, more harnesses.
