// Connects the side panel, the local Python server and the browser.
//
// panel  -> here:   ui_status, ui_task, ui_stop, ui_answer
// here   -> panel:  status, log, ask, done
// server -> here:   call {id, name, input}, log, done
// here   -> server: task, stop, result {id, value | error}, ping

import { Browser } from "./browser.js";
import { parseSites } from "./sites.js";

const FIRST_PORT = 8765;
const PORTS = 5;
const RETRY_MS = 2000;
const KEEPALIVE_MS = 20000; // Chrome stops an idle service worker after 30 seconds

let socket = null;
let serverMode = null; // "claude" or "demo", once the server said hello
let browser = null; // set while a task runs
let question = null;

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

const toPanel = (message) => chrome.runtime.sendMessage(message).catch(() => {}); // the panel may be closed
const log = (text, level = "info") => toPanel({ type: "log", text, level });
const status = () => ({ type: "status", mode: serverMode, running: Boolean(browser) });

function toServer(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function connect(offset = 0) {
  socket = new WebSocket(`ws://127.0.0.1:${FIRST_PORT + offset}`);
  socket.onmessage = (event) => onServerMessage(JSON.parse(event.data));
  socket.onclose = () => {
    if (serverMode) {
      serverMode = null;
      if (browser) finish("Lost the connection to the server.", "error");
      toPanel(status());
    }
    const next = (offset + 1) % PORTS;
    setTimeout(() => connect(next), next === 0 ? RETRY_MS : 100);
  };
}

setInterval(() => toServer({ type: "ping" }), KEEPALIVE_MS);

async function onServerMessage(message) {
  switch (message.type) {
    case "hello":
      serverMode = message.mode;
      toPanel(status());
      break;
    case "log":
      log(message.text, message.level);
      break;
    case "done":
      finish(message.text, message.level);
      break;
    case "call":
      try {
        toServer({ type: "result", id: message.id, value: (await runCall(message)) ?? null });
      } catch (error) {
        toServer({ type: "result", id: message.id, error: error.message || String(error) });
      }
      break;
  }
}

function runCall({ name, input }) {
  if (!browser) throw new Error("The task was stopped.");
  if (name === "state") return browser.state();
  if (name === "ask") return ask(input.text);
  return browser.call(name, input);
}

function ask(text) {
  return new Promise((resolve) => {
    question = { text, resolve };
    // With no panel open there is nobody to ask, so the answer is no
    chrome.runtime.sendMessage({ type: "ask", text }).catch(() => answer(false));
  });
}

function answer(allowed) {
  question?.resolve(allowed);
  question = null;
}

async function start({ task, sites, ask }) {
  if (!serverMode) throw new Error("Start the server first.");
  if (browser) throw new Error("A task is already running.");
  // Demo mode only opens a web search
  const allowed = serverMode === "demo" ? ["duckduckgo.com"] : parseSites(sites);
  if (!allowed.length) throw new Error("List at least one site the agent may use.");
  browser = new Browser({ sites: allowed, onStop: stop });
  try {
    await browser.openTab();
  } catch (error) {
    await finish(`Could not open a tab: ${error.message}`, "error");
    return;
  }
  toPanel(status());
  toServer({ type: "task", task, sites: allowed, ask });
}

function stop() {
  toServer({ type: "stop" });
  finish("Stopped.", "warning");
}

async function finish(text, level = "success") {
  answer(false);
  const finished = browser;
  if (!finished) return;
  browser = null;
  toPanel({ type: "done", text, level });
  toPanel(status());
  await finished.close();
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  switch (message.type) {
    case "ui_status":
      reply({ ...status(), question: question?.text });
      break;
    case "ui_task":
      start(message).then(() => reply({ ok: true }), (error) => reply({ ok: false, error: error.message }));
      return true; // replies later
    case "ui_stop":
      stop();
      break;
    case "ui_answer":
      answer(message.allowed === true);
      break;
  }
});

connect();
