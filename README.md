# Claude Browser Agent

[![CI](https://github.com/Goudurixx/computer_use_chrome_extension/actions/workflows/ci.yml/badge.svg)](https://github.com/Goudurixx/computer_use_chrome_extension/actions/workflows/ci.yml)

A Chrome extension that lets Claude carry out a task in your browser. You describe the task in a side panel and list the sites it may use. Claude then reads pages, clicks and types in a tab of its own, through a small Python server on your machine.

<p align="center">
  <img src="docs/images/sidepanel.png" alt="Side panel asking the user to allow a click on the Send button of a test form" width="300">
</p>
<p align="center"><em>The panel during an automated test, on a test page.</em></p>

> **Status: prototype.** The whole loop is tested in Chrome against a scripted stand-in for the Claude API. It has not been run with the real API yet.

## What a run looks like

The panel on the left, and what the agent sees on the right, before and after the user allows the click on Send. This is an automated test: the page is a test form and a script plays Claude's part.

<p align="center">
  <img src="docs/images/run.png" alt="Top: the panel asks to allow a click on Send, with the form filled in. Bottom: the form says thanks and the panel reports that the order is sent" width="700">
</p>

## Getting started

You need Chrome 118 or later, Python 3.10 or later and a [Claude API key](https://platform.claude.com/).

```sh
python3 -m venv .venv
source .venv/bin/activate
pip install -r client/requirements.txt
export ANTHROPIC_API_KEY=your_key_here   # or put it in a .env file
python client/server.py
```

1. In Chrome, open `chrome://extensions`, turn on Developer mode, click **Load unpacked** and select this folder. There is nothing to build.
2. Click the extension's icon to open the side panel. It should say **Connected to Claude**.
3. Enter a task and the sites it may use, then click **Run task**.

Chrome shows a "started debugging this browser" bar while a task runs. Pressing Cancel on it, or **Stop** in the panel, ends the task.

Without an API key the server runs in demo mode: it only opens a web search for your task.

| Variable | Default | |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | | Required, except in demo mode |
| `CLAUDE_MODEL` | `claude-sonnet-5-6` | Any model that supports the browser use tool |
| `MAX_TURNS` | `40` | Limit on the number of requests per task |
| `PC_SERVER_PORT` | `8765` | From 8765 to 8769, the ports the extension tries |

## Safety

The agent runs in your real Chrome profile, so on an allowed site it is signed in as you. **Use a separate Chrome profile, without your accounts, for anything you are not watching.**

- **Allowed sites:** pages elsewhere are blocked before they load, links and redirects included. `example.com` covers its subdomains. `*` allows every public site, but not local or private addresses.
- **Approval:** by default, the panel asks you before each click, key press or form entry.
- **Its own tabs:** the agent only sees the tab opened for the task, and tabs opened from it.
- **Local server:** it only listens on your machine and refuses connections from web pages.

What is on the pages it reads, screenshots included, is sent to the Claude API. A page can also contain text written to mislead the agent, so keep the list of sites short.

## How it works

```mermaid
flowchart LR
    UI["Side panel"] <-- "task, approvals, activity" --> BG["Service worker<br/>background.js, browser.js"]
    BG <-- "WebSocket on 127.0.0.1<br/>actions and results" --> SRV["Python server<br/>client/"]
    SRV <-- "browser_toolset_20260801" --> API[("Claude API")]
    BG <-- "chrome.debugger" --> PAGE[("The agent's tab")]
```

- **`client/server.py`** runs the conversation with Claude, using the SDK's tool runner.
- **`client/browser.py`** implements Claude's [browser use tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/browser-use-tool) by forwarding each action to the extension.
- **`browser.js`** carries out the actions through the Chrome DevTools Protocol, so clicks and keys are real input events.
- **`page.js`** runs inside the page, isolated from its scripts, to describe its content and fill in forms.
- **`sites.js`** decides which addresses are allowed.
- **`sidepanel/`** is the interface.

## Tests

```sh
pip install -r requirements-dev.txt
playwright install chromium
node --test tests/*.mjs
python -m pytest tests      # needs port 8765 free
```

## Limitations

- Content inside iframes is visible on screenshots, but cannot be read as text or by reference.
- Finding elements by description, zoom, drag and drop, file uploads, console and network access are not implemented. They are reported to Claude as disabled.
- One task at a time.

## Upstream: Anthropic's computer-use demo

The Docker-based computer-use demo is Anthropic's [computer-use-demo quickstart](https://github.com/anthropics/anthropic-quickstarts/tree/main/computer-use-demo) (MIT, Copyright 2024 Anthropic, PBC). Its `Dockerfile` and `image/entrypoint.sh` were adapted here, and the entrypoint also starts this extension's planner server next to the upstream services.

This repo does not include the upstream `computer_use_demo/` package or the `image/*.sh` service scripts that those files expect, so the Docker build and container entrypoint do not run as-is. They are kept for reference. The upstream README (the Docker, Bedrock and Vertex instructions) is the reference for that path.

## License

The upstream demo is MIT-licensed. This repository has no license file of its own yet.
