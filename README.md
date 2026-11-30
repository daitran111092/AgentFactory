# Agent Factory

**Run many Claude Code sessions in one window.** Answer every question and permission request from one place, split work into child sessions, browse and edit files, and keep going from your phone.

![Agent Factory: projects and sessions on the left, a session in the middle, tasks and accounts on the right](docs/images/hero.jpg)

---

## Features

### Answer Claude without switching windows
Questions, permission requests and plan approvals appear inside the chat as cards. The ❓ counter in the top bar takes you to the session that has waited longest.

| Permission request | Question with options | Plan approval |
|---|---|---|
| ![Permission card](docs/images/permission.jpg) | ![Question card](docs/images/question.jpg) | ![Plan approval card](docs/images/plan.jpg) |

### Keep many sessions in order
<img src="docs/images/sidebar.jpg" alt="Sidebar with projects, groups and status flags" width="260" align="right">

- Projects → groups → sessions
- **?** waiting for you · 👋 finished, needs a look · 🔍 in review · ⚙ 1/4 task progress
- Mark Done to archive a session
- Permission mode and effort can be changed per session, even while it runs (**Shift+Tab** cycles modes like the CLI)
- Claude Code, **Codex** or **OpenCode** sessions

<br clear="right">

### Desks: several sessions on one screen
Watch a few sessions side by side, or copy from one and paste into another. **Cmd/Ctrl+click** a session (or right-click → *Open beside*) to add a pane: two panes side by side or stacked, a third splits the other way, a fourth makes a 2×2 grid. Drag the dividers to resize.

A **Desk** is a saved layout with its sessions. Desks are tabs in the top bar: **+** for a new one, double-click to rename, ✕ to close, **Ctrl/Cmd+1…9** to switch. Everything is remembered across restarts.

![Three sessions on one Desk, a second Desk tab in the top bar](docs/images/desks.jpg)

### Split work into child sessions
Claude can propose several sessions at once through the built-in `factory` MCP server. You approve them with one click; each child reports back to its parent when it finishes.

| Claude proposes a split | Children run, parent gets their results |
|---|---|
| ![Spawn batch card](docs/images/split.jpg) | ![Children strip and results](docs/images/children.jpg) |

### See progress at a glance
Sessions report their own steps and tasks; the right column shows them live.

![Tasks column](docs/images/tasks.jpg)

### Files, editor and terminal next to the chat

| Browse and edit (Monaco) | Quick Open (Ctrl/Cmd+P), rendered Markdown | Built-in terminal |
|---|---|---|
| ![File tree and editor](docs/images/files.jpg) | ![Quick open over a rendered README](docs/images/quick-open.jpg) | ![Terminal panel](docs/images/terminal.jpg) |

### Accounts and MCP servers

| Several Claude/Codex accounts, usage rings, auto-switch at the limit; OpenCode uses the logins of its own CLI | MCP servers of the project and global config, with OAuth login |
|---|---|
| ![Accounts](docs/images/accounts.jpg) | ![MCP list](docs/images/mcp.jpg) |

### Continue from your phone
An optional relay serves a mobile PWA. Your computer only dials **out** to the relay; nothing connects in.

- Sessions grouped by project and group, folding sections, an Archived list
- Answer questions and permission requests, read and reply
- Start a new session in any project with **+**

| Sessions by project and group | Answer a question | Read and reply | Start a session |
|---|---|---|---|
| <img src="docs/images/phone-list.jpg" width="200" alt="Phone session list"> | <img src="docs/images/phone-question.jpg" width="200" alt="Phone question card"> | <img src="docs/images/phone-chat.jpg" width="200" alt="Phone chat"> | <img src="docs/images/phone-new.jpg" width="200" alt="New session from the phone"> |

```mermaid
flowchart LR
  P["📱 Mobile PWA"] -- "HTTPS/WSS + email login" --> CF["Cloudflare Access"]
  CF --> R["Relay (Railway)"]
  B["Bridge in the daemon<br/>(your computer)"] -- "outbound WSS + service token" --> CF
  B <--> D["Daemon"] <--> C["Claude Code"]
```

Setup guide (Railway + Cloudflare Access): [docs/relay-setup.md](docs/relay-setup.md).

### Skins
Seven skins, switched instantly from the top bar.

| Shapez | Yone |
|---|---|
| ![Shapez skin](docs/images/skin-shapez.jpg) | ![Yone skin](docs/images/skin-yone.jpg) |
| **Jinx** | **Doctor Strange** |
| ![Jinx skin](docs/images/skin-jinx.jpg) | ![Doctor Strange skin](docs/images/skin-strange.jpg) |

Character artwork is copyrighted, so it is not in the repo or default builds. To use your own images, put them in `packages/ui/art/` (git-ignored) and build with `VITE_AF_ART=1`. Never distribute such a build.

---

## How it works

```mermaid
flowchart LR
  UI["Desktop app / browser UI"] <-- "HTTP + WebSocket<br/>(127.0.0.1, token)" --> D["Daemon"]
  D <-- "stream-json" --> C1["claude"]
  D <-- "stream-json" --> C2["claude"]
  D <-- "app-server" --> X["codex"]
  D <-- "ACP / stdio" --> O["opencode acp"]
  C1 -. "factory MCP<br/>(permissions, questions, spawn, progress)" .-> D
  D --> DB[("SQLite")]
  D -. "optional" .-> R["Relay → phone"]
```

The daemon starts each session as a Claude Code, Codex or OpenCode CLI process and routes its permission prompts and questions back to the UI (Claude through a small MCP server, Codex through its app-server protocol, OpenCode through ACP). It listens on `127.0.0.1` only and every API call needs a token.

OpenCode sessions need the [OpenCode CLI](https://opencode.ai) on `PATH` (or set `FACTORY_OPENCODE_BIN`); the app uses the logins already stored by `opencode auth`, and its account card logs in by opening the OpenCode auth wizard.

## Install

Requires the [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code), installed and logged in (`claude --version`; run `claude` once to log in).

### Desktop app (macOS, Windows, Linux)
Bundles Node and the UI. Building needs Node ≥ 22.13 and pnpm 10.

```bash
git clone https://github.com/daitran111092/AgentFactory.git && cd AgentFactory
pnpm install
pnpm desktop              # run from source
pnpm desktop:dist         # package for this OS → packages/desktop/release/
```

| OS | Output |
|---|---|
| macOS | `.dmg`, `.zip` |
| Windows | NSIS `.exe` installer |
| Linux | `.AppImage`, `.deb` |

Builds are unsigned. macOS: `xattr -cr "/Applications/Agent Factory.app"` if the app was downloaded. Windows: SmartScreen → "More info → Run anyway".

### In the browser

```bash
pnpm install
pnpm release:local        # installs a stable build to ~/.agent-factory/app, serves on port 4870
pnpm start:stable         # after a reboot: start it again (or print the link if running)
```

The link with `?token=` is in the `Agent Factory ready: …` line of `~/.agent-factory/daemon.log`. `pnpm service:install` starts it at login (macOS launchd).

## Development

```bash
pnpm dev                  # daemon (4871) + UI dev server; open the "Dev UI: http://localhost:5173/?token=…" line
pnpm test                 # unit + integration
pnpm e2e                  # Playwright against a scripted fake Claude
pnpm screenshots          # regenerate the images in this README
```

| Package | Role |
|---|---|
| `packages/daemon` | Runs the CLIs, stores sessions (SQLite), HTTP + WebSocket API, bridge to the relay |
| `packages/ui` | Web UI (React + Vite) |
| `packages/desktop` | Electron app wrapping daemon + UI |
| `packages/relay` | Cloud WebSocket relay |
| `packages/relay-ui` | Mobile PWA served by the relay |
| `packages/shared` | Shared types and protocol |
| `packages/fake-claude` | Scripted CLI stand-in for tests and screenshots |

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `FACTORY_PORT` | 4870 | Daemon port |
| `FACTORY_DATA_DIR` | `~/.agent-factory` | Database, token, logs, `relay.json` |
| `FACTORY_CLAUDE_BIN` | `claude` | Claude Code command (a `.mjs` file runs with node) |
| `FACTORY_CLAUDE_PROJECTS` | `~/.claude/projects` | Where past CLI sessions are read from |
| `FACTORY_IMAGE_MODE` | `inline` | `file` if the CLI does not accept inline images |
| `FACTORY_DEV_ORIGINS` | — | Allowed dev UI origins, e.g. `http://localhost:5173` |

## License

[MIT](LICENSE)
