# Computer Use Chrome Extension Bridge

A Manifest V3 Chrome extension that lets a local planner drive the browser: a side panel sends a task, a Python WebSocket server turns it into browser actions (with Claude Computer Use when an API key is set, otherwise a simple rule-based planner), and the extension executes them in the active tab.

<p align="center">
  <img src="docs/images/sidepanel.png" alt="Side panel showing the Computer Use Agent UI with a sample flight search task and its activity log" width="300">
</p>
<p align="center"><em>Side panel with sample data (a demo state, not a recorded run).</em></p>

> **Status: prototype.** The bridge and the action pipeline run end to end, but the Claude-driven loop is not closed yet. See [Status and known gaps](#status-and-known-gaps).

## How it's built

```mermaid
flowchart LR
    UI["Side panel<br/>sidepanel/index.js"] -- "chrome.runtime ui_task" --> BG["Background service worker<br/>background.js"]
    BG -- "WebSocket ws://127.0.0.1:8765<br/>task" --> SRV["Planner server<br/>client/server.py"]
    SRV -- "Claude Computer Use API<br/>(if ANTHROPIC_API_KEY)" --> API[("Anthropic API")]
    SRV -. "fallback: rule-based planner" .-> SRV
    SRV -- "action JSON<br/>navigate / find / type / click / submit" --> BG
    BG -- "chrome.tabs.sendMessage" --> CS["Content script<br/>content/content.js"]
    CS -- "DOM actions" --> PAGE[("Web page")]
    BG -- "result / status" --> UI
```

What lives where:

- **`background.js`**: owns the single WebSocket connection to the Python server (retries on ports 8765 to 8769), routes side panel messages, handles tab-level actions (`navigate`, `switchTab`, `getActiveTab`), and forwards everything else to the content script of the target tab. It also drops duplicate action IDs for 60 seconds.
- **`content/content.js`**: the DOM executor. Supports `find`, `click`, `type`, `submit`, `scroll` and `getHTML` by CSS selector.
- **`sidepanel/`**: a small status and test-task UI. It shows the connection state, sends a task, and logs what comes back.
- **`client/server.py`**: an `asyncio` WebSocket server (`websockets` 12). Without an API key it uses a fallback planner (`plan_actions_simple`). With a key it runs a Claude loop using the `computer_20250124` tool and maps `screenshot`, `left_click`, `type` and `navigate` to extension actions.
- **`manifest.json`**, **`package.json`**, **`dist/sidepanel.bundle.js`**: the MV3 manifest, and a Rollup build of the side panel script.

## Features

- Side panel task entry with live connection status and an activity log
- Local WebSocket bridge between the browser and a Python planner, with reconnect and port fallback
- Primitive DOM actions in the content script: find, click, type, submit, scroll, read HTML
- Tab actions in the background worker: navigate (debounced), switch tab, read the active tab
- Optional Claude Computer Use planning, with a rule-based fallback when no key is set

## Tech stack

- JavaScript (Chrome Extension MV3, service worker, content script), Rollup 4 for the side panel bundle
- Python 3, `websockets` 12, `anthropic` SDK, `python-dotenv`
- Anthropic Computer Use beta tool (`computer_20250124`) for the planner

## Getting started

Requirements: Node.js with npm, Python 3, and Google Chrome.

```sh
# 1. Build the side panel bundle
npm install
npm run build

# 2. Start the planner server (listens on ws://127.0.0.1:8765)
python3 -m venv .venv
source .venv/bin/activate
pip install -r client/requirements.txt
export ANTHROPIC_API_KEY=your_key_here   # optional; without it the rule-based fallback runs
python client/server.py
```

3. In Chrome, open `chrome://extensions`, enable Developer mode, click **Load unpacked** and select this folder.
4. Open the side panel from the toolbar, check that it says **Connected**, and enter a task.

Environment variables: `PC_SERVER_PORT` changes the server port (default `8765`). The planner also reads `ANTHROPIC_API_KEY` from the environment or a `.env` file.

## Status and known gaps

What was checked: the server starts, answers `ping`, and returns a plan and actions for a task when no API key is set (checked with a local WebSocket client). The extension itself and the Claude-driven loop were not run, because no Chrome session or API key was available for this write-up.

Known gaps in the current code:

- **The server never receives action results.** The background worker sends results only to the side panel, so `wait_for_browser_response` in `client/server.py` is a placeholder that returns fixed text. The Claude loop is therefore open-loop.
- The `screenshot` action is mapped to `getHTML`, not to a real screenshot.
- `left_click` ignores its coordinates and clicks a hard-coded selector.
- `upload` is not implemented in the content script.
- `manifest.json` lists `images/icon*.png` for the toolbar icon, and those files are not in the repo.
- The setup text in the side panel mentions `client/agent.py`, which does not exist.

## Upstream: Anthropic's computer-use demo

The Docker-based computer-use demo is Anthropic's [computer-use-demo quickstart](https://github.com/anthropics/anthropic-quickstarts/tree/main/computer-use-demo) (MIT, Copyright 2024 Anthropic, PBC). Its `Dockerfile` and `image/entrypoint.sh` were adapted here, and the entrypoint also starts this extension's planner server next to the upstream services.

This repo does not include the upstream `computer_use_demo/` package or the `image/*.sh` service scripts that those files expect, so the Docker build and container entrypoint do not run as-is. They are kept for reference. The upstream README (the Docker, Bedrock and Vertex instructions) is the reference for that path.

## License

The upstream demo is MIT-licensed. This repository has no license file of its own yet.
