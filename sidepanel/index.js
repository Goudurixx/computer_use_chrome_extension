const $ = (id) => document.getElementById(id);
const taskInput = $("task-input");
const sitesInput = $("sites-input");
const askInput = $("ask-input");

const STATUS = {
  claude: "Connected to Claude",
  demo: "Connected, demo mode (no API key)",
};

let state = { mode: null, running: false };

function addLog(text, level = "info") {
  const entry = document.createElement("div");
  entry.className = `log-entry log-${level}`;
  entry.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  $("logs").append(entry);
  entry.scrollIntoView({ block: "nearest" });
}

function render() {
  const { mode, running } = state;
  $("connection-status").textContent = STATUS[mode] || "Disconnected";
  $("connection-status").className = `status-indicator ${mode ? "connected" : "disconnected"}`;
  $("setup").hidden = mode === "claude";
  $("run-task").hidden = running;
  $("stop-task").hidden = !running;
  const ready = taskInput.value.trim() && (mode === "demo" || sitesInput.value.trim());
  $("run-task").disabled = !mode || !ready;
}

function showQuestion(text) {
  $("question").hidden = !text;
  $("question-text").textContent = text || "";
  if (text) $("deny").focus();
}

function answer(allowed) {
  showQuestion(null);
  chrome.runtime.sendMessage({ type: "ui_answer", allowed });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type === "status") {
    state = message;
    render();
  } else if (message.type === "log") {
    addLog(message.text, message.level);
  } else if (message.type === "ask") {
    showQuestion(message.text);
    reply(true); // tells the background script that somebody is there to answer
  } else if (message.type === "done") {
    showQuestion(null);
    addLog(message.text, message.level);
  }
});

$("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const task = taskInput.value.trim();
  localStorage.setItem("sites", sitesInput.value);
  addLog(`Task: ${task}`);
  const result = await chrome.runtime.sendMessage({
    type: "ui_task", task, sites: sitesInput.value, ask: askInput.checked,
  });
  if (!result?.ok) addLog(result?.error || "Could not start the task.", "error");
});
taskInput.addEventListener("input", render);
sitesInput.addEventListener("input", render);
$("stop-task").addEventListener("click", () => chrome.runtime.sendMessage({ type: "ui_stop" }));
$("allow").addEventListener("click", () => answer(true));
$("deny").addEventListener("click", () => answer(false));

sitesInput.value = localStorage.getItem("sites") || "";
state = await chrome.runtime.sendMessage({ type: "ui_status" });
showQuestion(state.question);
render();
