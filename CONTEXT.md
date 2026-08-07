# mst — Project & Session Context

Continuity document for `multi-session-tool` ("mst"). If you (an agent) are
starting a fresh session on this repo, read this first. It captures the
architecture, the machine-specific setup, the debugging knowledge we've built
up, and the current state of the work — so you don't have to re-derive it.

Repo: `/home/skylab/Documents/multi-session-tool`
Remote: `git@github.com:hasan-sai/multi-session-tool.git` (branch `main`)
Stack: Node >= 22 (here **v26.5.0** via nvm) + TypeScript, `node:sqlite`
(built-in), `ws` (event bus), `blessed` (TUI), `electron` (GUI).

---

## 1. What this is

A dashboard that watches every AI coding-agent session on the machine — codex,
Claude Code, opencode — regardless of whether they run in tmux, plain
terminals, or VS Code terminals — classifies whether each **needs your
attention**, and surfaces them in a TUI and a small always-on-top GUI widget.

Attention statuses: `running` / `needs-attention` / `error` / `unread` /
`idle` / `unknown`. Attention reasons: `ask-user` / `approval` / `error` /
`stalled` / `prompt` / `unhandled`.

---

## 2. Current machine setup (this host)

- OS: Linux, **GNOME Shell 42.9 on Wayland**.
- Node: `/home/skylab/.nvm/versions/node/v26.5.0/bin/node`.
- The daemon runs as a **persistent user systemd service** so it survives
  logout/login (a transient `mst daemon` does NOT survive).
  - Unit: `~/.config/systemd/user/mst-daemon.service`
  - `ExecStart=.../bin/mst.js daemon`, `Environment=MST_EXCLUDE_CWD=/home/skylab/.no-mistakes`, `Restart=on-failure`, `RestartSec=2`, `WantedBy=default.target`.
  - Live log: `journalctl --user -u mst-daemon -f`
  - Restart after code changes: `systemctl --user restart mst-daemon`
- Daemon listens on `127.0.0.1:37890` (`/api/sessions`, `/health`,
  `/api/events`, `POST /api/sessions/<id>/seen`, WS at `/ws`).
- **GNOME Shell extension** `mst-window-focus@multi-session-tool` is installed
  at `~/.local/share/gnome-shell/extensions/mst-window-focus@multi-session-tool`
  (source lives in the repo under `extensions/`). It is **loaded only after a
  relogin on Wayland** — installing it after GNOME Shell started does not load
  it; you must log out/in. A second extension `agent-switchboard@skylabs-ai.com`
  also exists; it is unrelated (focuses pre-captured gnome-terminal tabs) and
  coexists without conflict.

### Verify the extension + focus path

```bash
gnome-extensions list | grep mst            # must show mst-window-focus@multi-session-tool
gdbus call --session --dest org.gnome.Shell \
  --object-path /org/mst/WindowFocus \
  --method org.mst.WindowFocus1.Ping        # -> ('1',)
gdbus call --session --dest org.gnome.Shell \
  --object-path /org/mst/WindowFocus \
  --method org.mst.WindowFocus1.ActivateWindow <pid>   # (true,'focused')
```

---

## 3. Quick commands

```bash
npm install && npm run build
npm test                      # typecheck + unit tests -> 62 passing (Aug 2026)
npm run build                 # tsc -> dist/
npm run typecheck             # tsc --noEmit
mst status                    # one-shot table
mst daemon                    # run in foreground (dev); normally systemd unit
mst tui                       # blessed dashboard (ws://127.0.0.1:37890/ws)
mst gui                       # electron widget (or npm run gui)
mst run <harness> [args...]   # launch a session in a tmux window
mst hooks install             # install codex/claude hooks for exact events
mst status --json             # machine-readable, useful for debugging
```

Restart/verify daemon after any change:

```bash
systemctl --user restart mst-daemon && journalctl --user -u mst-daemon -n 20 --no-pager
curl -s http://127.0.0.1:37890/api/sessions | node -e \
  "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{for(const s of JSON.parse(d))console.log(s.status,s.harness,s.label)})"
```

---

## 4. Architecture

```
               ┌───────────────────────── mst daemon ─────────────────────────┐
 codex  ──────▶│  adapters: tmux · codex · claude · opencode · process(/proc) │
 claude ──────▶│   └─ linkSessions (merge surfaces into transcripts)          │
 opencode ────▶│      └─ attention classify() → SessionStore → WS/REST  ──────▶── mst tui
               │  hooks bridge (POST /api/events) · notifications (notify.ts) │── mst gui
               └──────────────────────────────────────────────────────────────┘
```

Poll cycle (1s default): each adapter `poll()` → all sessions collected →
`linkSessions()` merges tmux/pty "surface" sessions into transcript sessions →
`filterOpen()` drops sessions that aren't open anywhere → `store.upsert()` →
diff broadcasts over WS. See `src/daemon/index.ts`, `src/core/link.ts`,
`src/core/live.ts`, `src/core/store.ts`.

Discovery is **harness-driven** (we read the harness's own transcript), not
terminal-driven:

| Harness  | Data source                                      | Adapter file          |
| -------- | ------------------------------------------------ | --------------------- |
| codex    | `~/.codex/sessions/**/rollout-*.jsonl`           | `src/adapters/codex.ts` |
| claude   | `~/.claude/projects/**/<session>.jsonl`          | `src/adapters/claude.ts` |
| opencode | `~/.local/share/opencode/opencode.db` (SQLite)   | `src/adapters/opencode.ts` |
| tmux     | `tmux list-panes` / `capture-pane` (live)        | `src/adapters/tmux.ts` |
| any plain-terminal | `/proc` scan of live harness processes  | `src/adapters/process.ts` |

New harness = a new file in `src/adapters/`. Interface in `src/adapters/adapter.ts`.

---

## 5. Adapters & their gotchas (important debugging knowledge)

### 5.1 codex — `src/adapters/codex.ts`
- Reads JSONL rollouts under `~/.codex/sessions`. First line is `session_meta`
  (gives id, cwd). **Until session_meta is parsed there is no stable identity** —
  the adapter now waits for it (`if (!st.sessionId) { states.delete; continue; }`)
  so it never emits a temporary `codex:<file>` duplicate.
- Approval detection: tracks an **escalated tool call** whose output was never
  written (`pendingApproval = escalatedIds.size > 0`), see `codex.ts:176`.
- Sessions whose cwd matches `MST_EXCLUDE_CWD` prefixes (the no-mistakes
  skill's codex exec worktrees) are dropped (`isExcludedCwd`).

### 5.2 claude — `src/adapters/claude.ts`
- Reads JSONL under `~/.claude/projects`. Parses `assistant` / `user` messages.

### 5.3 opencode — `src/adapters/opencode.ts` ⚠️ most subtle
- Reads **SQLite** via `node:sqlite` (read-only), table `part`, JSON in `data`.
- `parsePartData()` extracts `type`, `status`, `tool`, `text`, `hasMeta`
  (whether a `metadata` object is present), `streaming` (non-empty
  `metadata.output`), and `questionText` (from `state.input.questions`).
- **Permission wait detection** — the key insight (this was the hardest bug):
  - opencode emits tool parts as `{status:"pending"}` → `{status:"running",
    input, time:{start}}` → on completion adds `output`, `metadata`,
    `time:{end}`.
  - **While blocked on a permission prompt, the tool part sits at
    `status:"running"` with NO streamed output and its `time_updated` frozen.**
    `metadata.output` is NOT a reliable discriminator: bash parts get
    `metadata.output:""` written at creation (so they look "has metadata" while
    still blocked), while write/read parts have no metadata key until
    completion. Only non-empty (streamed) output and a moving `time_updated`
    prove the tool really ran. opencode may still stream text parts AFTER the
    tool was created, so the frozen tool is NOT necessarily `parts[0]`.
  - `blockedTool(parts)` scans newest-first for the first tool part before any
    `step-finish` that is `running|pending` and `!streaming` (empty output).
  - `isApprovalWait(parts, now)` = `blockedTool` present and frozen ≥
    `config.approvalMs` (**default 20s**, env `MST_APPROVAL_MS`; was 90s — too
    slow to ever catch real ~30–45s waits).
  - The freeze clock is the tool part's OWN `time_updated`, not the trailing
    text part.
- **Human-input / clarification detection** (the purple prompt):
  - opencode asks the user via the **`question` tool**: a part with
    `tool:"question"` that stays `running|pending` until the user answers
    (answers land in `metadata.answers` on completion). There is **no**
    `type:"ask"` part in this opencode version — earlier code looked for one
    and never found it.
  - `pendingQuestion(parts)` returns the question text if the newest uncompleted
    tool is an unanswered `question` tool. No freeze threshold needed — an
    unanswered question always means "waiting on the user".
- The `event` table (seq/timestamp inside data JSON, no time column) was used to
  reverse-engineer all of the above. `session_input` table is empty and
  `permission` table is empty in current opencode — no permission state is
  persisted; only the frozen-part signature exists.
- `turnComplete = row.time_updated + 500 >= newestPartTime`; opencode bumps
  `session.time_updated` at step/turn boundaries.

### 5.4 tmux — `src/adapters/tmux.ts`
- `tmuxStatus()` (exported, tested) classifies a pane: `dead` → unread;
  **`hasWaitingMarker`** (codex "• Waiting for background terminal") →
  needs-attention/prompt (checked before the running buffer); active-but-prompt
  on screen (`hasPrompt`) → needs-attention/prompt; **`hasWorkingMarker`**
  (codex "• Working (12m • esc to interrupt)" / "• Running <cmd>") → strong
  `running` with `working: true` (the harness never draws its working marker
  and its approval prompt simultaneously, so this is ground truth for
  "still working"); silent → idle/unknown.
- Also reads the process pid running in the pane (`match.pid`) and its cwd.

### 5.5 process — `src/adapters/process.ts`
- Scans `/proc` for live harness processes (codex/claude/opencode) not in tmux
  — covers plain terminals and VS Code terminals. Sessions have `meta.linkedId`
  (session id from cmdline, see §6). Excluded cwd filter applies here too.
- `src/adapters/focus.ts` walks `/proc` again to find the terminal emulator
  window hosting a tmux client (see §7).

### 5.6 base helpers — `src/adapters/base.ts`
- `sessionIdFromCmdline(harness, cmdline)` extracts the transcript session id
  from a live process's cmdline: codex `/resume <uuid>/`, opencode `-s ses_...`,
  claude `-c|--continue|--resume <id>`. Regexes in `HARNESS_SESSION_ID_RE`.

---

## 6. Linking & de-duplication — `src/core/link.ts`

Two kinds of sessions:
- **Primary**: has a transcript transport (`logfile`/`sqlite`) — carries rich state.
- **Supplementary**: tmux pane / pty process — live surface signals only.

`linkSessions()` folds supplementary sessions into the transcript that actually
hosts them, in two passes:

1. **By session id** (authoritative): if a supplementary session has
   `meta.linkedId` matching a primary's `id`, merge them — regardless of cwd.
   This fixes the duplicate-session bug where `codex resume <id>` was launched
   from a parent directory (process cwd ≠ transcript cwd), which broke plain
   cwd matching.
2. **By harness+cwd** (fallback): attach all unmatched supplementary signals
   for a key to the **single most recently started** primary. (Attaching to an
   older stale transcript kept it listed "fresh" forever.)

`mergeSurface()` rules:
- Merge transports, bump `lastActivityAt`, fill `lastLine` if unset.
- A pane prompt (`needs-attention`) overrides a transcript's idle/stalled guess.
- A `running` surface overrides idle/unread/stalled transcript guesses **only
  if** the surface has `meta.working === true` (strong tmux marker) OR the
  transcript is idle/unread/unknown/stalled — the weak 30s "recently active"
  buffer must not hide an approval wait. A `turnComplete` transcript is never
  overridden back to running.

`disambiguateLabels()` appends start time to labels when multiple sessions
share harness+cwd (so duplicate-looking rows are distinguishable).

`filterOpen()` (`src/core/live.ts`) keeps sessions that have a tmux transport,
were active within `openGraceMs`, or host a live process.

---

## 7. Attention state machine — `src/core/attention.ts`

`classify(snapshot)` order (newest-decision-wins):

1. `hasError` → `error`.
2. `permissionPending` → needs-attention/prompt.
3. `askPrompt` (opencode question tool) → needs-attention/ask-user.
4. `pendingApproval && idleMs > finishGraceMs` → needs-attention/approval.
5. `turnComplete && lastRole==="assistant" && idleMs > finishGraceMs` →
   **unread** (a completed turn is NOT waiting on the user — final text may
   quote ask/approve phrases without asking).
6. `idleMs < activeMs` → running.
7. `asksForInput` (trailing `?`, ask patterns) → needs-attention/ask-user.
8. Non-opencode `pendingTurnMs > stalledMs` → needs-attention/stalled
   (opencode quiet turns are just thinking/composing — exempted).
9. `pendingTurnMs === undefined && lastRole === "assistant" &&
   (turnComplete || harness !== "codex") && idleMs > promptSilenceMs` → unread.
10. `idleMs > idleMs` → idle; etc.

Prompt regexes live in `PROMPT_PATTERNS` / `ASK_PATTERNS` / `ERROR_PATTERNS`.

---

## 8. Window focus — `src/adapters/focus.ts` + GNOME extension

Problem: on **Wayland**, ordinary processes can't focus windows. After a tmux
jump, the terminal window hosting that session wouldn't come to the foreground.

- `focusTmuxTerminal(target)` (`focus.ts:169`) resolves the tmux session name,
  finds the client tty (`tmux list-clients -t <session> -F '#{client_tty}'`),
  finds every process attached to that tty (`/proc/<pid>/stat` tty number),
  walks up the process tree until a known terminal emulator comm
  (`TERMINAL_COMMS` set; kernel truncates comm to 15 chars so prefixes are
  matched), then `focusWindow(pid)`.
- `focusWindow(pid)` first calls the GNOME extension over D-Bus
  (`org.mst.WindowFocus1.ActivateWindow <pid>` on `/org/mst/WindowFocus` via
  `org.gnome.Shell`); falls back to `xdotool search --pid` / `wmctrl` if
  DISPLAY is set and the extension is unavailable.
- The extension (`extensions/mst-window-focus@multi-session-tool/extension.js`)
  finds the window for a pid (or an ancestor/descendant process) on the active
  workspace, unminimizes and activates it. Legacy `imports.gi` API
  (Shell 40–44); installed path is `~/.local/share/gnome-shell/extensions/...`.
- GUI (`src/gui/main.ts`) and TUI (`src/tui/index.ts`) call it after `jump` and
  the GUI shows a toast confirming focus (or warning that the extension is
  needed).
- Jump mechanics (`src/adapters/jump.ts`): tmux sessions → `tmuxJump`;
  transcript-only sessions → spawn a terminal running `codex resume <id>` /
  `opencode -s <id>` (`MST_TERMINAL` overrides the terminal picker); live
  process-only sessions → fresh harness in cwd.

---

## 9. Config knobs — `src/core/config.ts`

All env vars, with defaults:

| Var | Default | Meaning |
| --- | --- | --- |
| `MST_PORT` | 37890 | daemon port |
| `MST_POLL_INTERVAL_MS` | 1000 | poll interval |
| `MST_ACTIVE_MS` | 30s | "recently active" running buffer |
| `MST_IDLE_MS` | 60s | idle threshold |
| `MST_DONE_MS` | 15m | long-silent → idle |
| `MST_STALLED_MS` | 5m | non-opencode quiet turn → stalled |
| `MST_APPROVAL_MS` | **20s** | frozen output-less tool part → approval wait |
| `MST_PROMPT_SILENCE_MS` | 5s | quiet prompt on screen → prompt |
| `MST_FINISH_GRACE_MS` | 10s | grace after turnComplete before unread/approval |
| `MST_HORIZON_MS` | 4h | discovery window |
| `MST_NOTIFY_FRESH_MS` | 30m | only notify fresh blockers |
| `MST_NOTIFY_DELAY_MS` | 60s | notify only after continuous block |
| `MST_OPEN_GRACE_MS` | 5m | keep listed after last activity |
| `MST_REMOVE_GRACE_MS` | 30s | remove vanished sessions |
| `MST_EXCLUDE_CWD` | `~/.no-mistakes` | cwd prefixes whose sessions are hidden (comma-separated) |
| `MST_NOTIFY` | `1` | `0` disables notifications |
| `MST_TERMINAL` | auto | terminal emulator for jump spawn |
| `CODEX_SESSIONS_DIR` / `CLAUDE_CONFIG_DIR` / `OPENCODE_DB` | defaults | transcript locations |

---

## 10. Testing

```bash
npm test   # tsc -p tsconfig.json && node --test "dist/**/*.test.js"
```

Currently **62 tests passing**. Per-area: `codex.test.ts`, `opencode.test.ts`
(part parsing, `blockedTool`, `pendingQuestion`, approval timing),
`tmux.test.ts` (`tmuxStatus`), `process.test.ts` (`sessionIdFromCmdline`),
`link.test.ts` (id-based + cwd-based merging, label disambiguation),
`attention.test.ts` (classify decisions), `config.test.ts`, `focus.test.ts`.

To verify a change end-to-end without touching the live DB: copy
`~/.local/share/opencode/opencode.db`, insert synthetic rows (fake session +
message + part; watch NOT NULL columns: `session.project_id`, `slug`,
`version`, token/cost counters), point `OPENCODE_DB` at the copy, purge
`require.cache` for `dist/`, and poll the built `OpencodeAdapter`. See the
`synthetic e2e` pattern used during the permission/question fix.

---

## 11. Recent work log (what was done "so far")

Chronological (git history):

- **Foundation**: daemon, `mst status`, TUI; codex/claude/opencode transcript
  adapters; attention classification. (Initial commits)
- **P1**: tmux adapter + transcript↔tmux linking + jump-to-session; hooks
  bridge + `mst hooks install`; desktop notifications; `mst run` tmux launcher.
- **GUI**: Electron widget — always-on-top, tray icon, bento/neumorphic
  redesign, minimize-to-dock pill (`gui/index.html`, `dock.html`).
- **TUI**: sidebar+detail layout, box-drawing table, 256-color palette.
- **Duplicate-session bug fixed** (Aug 2026): sessions showing rows that
  "weren't there". Root cause: `codex resume` launched from a parent dir → the
  process cwd differed from the transcript cwd → cwd-based linking never merged
  the tmux/pty surface into the transcript. Fixed with
  `sessionIdFromCmdline` + `meta.linkedId` id-based merge in `link.ts`.
- **Pipeline-cwd exclusion**: `MST_EXCLUDE_CWD` + `isExcludedCwd()` drop
  no-mistakes codex worktrees from codex and /proc adapters.
- **Window focus** (this batch): GNOME extension `mst-window-focus` + `focus.ts`
  to raise the terminal after tmux jumps on Wayland; GUI jump-result toasts;
  TUI focus integration. Extension required a relogin to load.
- **opencode permission/question detection** (this batch): fixed two
  misses — (1) permission waits showed as `running` (blocked tool frozen at
  `running` with no metadata; 90s threshold too long → now 20s and scan-based);
  (2) purple clarifications never detected (`question` tool part, not
  `type:"ask"`). 62 tests green.
- **Permission-wait v2 (post-commit fix)**: a live `~/.config/systemd/user/*`
  bash permission still showed `running`. Root cause: bash blocked parts DO get
  `metadata.output:""` at creation (`hasMeta=true`), so the `!hasMeta` guard in
  `blockedTool` never matched. The real signature is a frozen `time_updated` +
  no streamed output (a genuinely running tool keeps bumping `time_updated` as
  output streams). Removed the `hasMeta` requirement; verified against a live
  blocked part.
- **Daemon persistence**: transient daemon died on logout → persistent user
  systemd unit `~/.config/systemd/user/mst-daemon.service`.

---

## 12. Known gotchas / pitfalls (re-learn before touching)

- **opencode `part` table**: only tool parts with no **streamed output** are
  permission-blocked; parts are ordered by `time_updated DESC`; the event table
  has no time column (timestamps live in data JSON). Do NOT key off the
  `metadata` object — bash parts get `metadata.output:""` at creation while
  blocked, write/read parts get no metadata until completion. The signal is a
  frozen `time_updated` + empty output.
- **`type:"ask"` does not exist** in opencode — questions are `tool:"question"`.
- **Wayland relogin** required for the focus extension to load.
- **Agent focus rules**: do NOT commit unless asked; `npm test` before
  finishing; never log secrets; the user runs multiple agent sessions — a codex
  session for this repo's sibling `manage-session-tool` is expected and normal.
- **`turnComplete`** semantics: opencode bumps `session.time_updated` at
  step/turn boundaries — used to distinguish "finished turn" from "still
  streaming".
- The no-mistakes skill spawns codex exec worktrees under `~/.no-mistakes`;
  those must never appear in the dashboard (`MST_EXCLUDE_CWD`).

---

## 13. Roadmap / next steps

Per `PLAN.md` and README: **P2** = Electron GUI (mostly done), remote mode
(`daemon --host`, `tui --url`, `status --url`). Planned next: **VS Code
extension** (panel consuming the WS API), `mst run` PTY tee for non-tmux hosts,
more harnesses (aider / gemini-cli / cursor). Also noted: auth token / TLS for
sharing one daemon per host; docs for running one daemon per host.

Reference docs: `README.md` (user-facing), `PLAN.md` (design).
