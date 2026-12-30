"""Runs the real extension in Chrome with the real server. Only the Claude API is replaced, by a script."""

import base64
import json
import os
import re
import socket
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent

FORM = """<!doctype html><title>Order form</title>
<h1>Order</h1>
<form onsubmit="event.preventDefault(); document.querySelector('output').textContent =
  `Thanks ${who.value}, ${size.value}, ${gift.checked ? 'gift' : 'no gift'} ${event.isTrusted}`">
<label>Name <input id="who"></label>
<label>Secret <input type="password" value="hunter2"></label>
<select id="size" aria-label="Size"><option>Small</option><option>Large</option></select>
<label><input type="checkbox" id="gift"> Gift</label>
<button>Send</button></form><output></output>
<p hidden>invisible text</p>
<a href="/redirect">Leave</a> <a href="/second" target="_blank">More</a>
<div style="height:3000px"></div><button>Far below</button>"""


class Site(BaseHTTPRequestHandler):
    seen = []

    def do_GET(self):
        self.seen.append(self.headers["Host"].split(":")[0] + self.path)
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{self.server.server_port}/private")
            self.end_headers()
            return
        body = FORM if self.path == "/" else f"<title>Page {self.path}</title><p>Content of {self.path}</p>"
        self.reply(body.encode(), "text/html; charset=utf-8")

    def reply(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class Claude(Site):
    """Answers each request with the next step of the script. A step gets the last tool results."""

    steps = []
    requests = []

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.requests.append(request)
        last = request["messages"][-1]["content"]
        results = last if isinstance(last, list) else []
        step = self.steps[len(self.requests) - 1]
        try:
            step = step(results) if callable(step) else step
        except Exception as error:
            shown = [r["content"] if isinstance(r["content"], str) else [str(b)[:1500] for b in r["content"]] for r in results]
            step = f"Script failed: {error!r}\n{shown}"
        if isinstance(step, str):
            content, stop = [{"type": "text", "text": step}], "end_turn"
        else:
            content = [
                {"type": "tool_use", "id": f"toolu_{len(self.requests)}_{i}", "name": name,
                 "toolset_name": "browser", "input": input}
                for i, (name, input) in enumerate(step)
            ]
            stop = "tool_use"
        self.reply(json.dumps({
            "id": "msg_1", "type": "message", "role": "assistant", "model": request["model"],
            "content": content, "stop_reason": stop, "stop_sequence": None,
            "usage": {"input_tokens": 1, "output_tokens": 1},
        }).encode(), "application/json")


def serve(handler):
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def text_of(result):
    if isinstance(result["content"], str):
        return result["content"]
    return "\n".join(block["text"] for block in result["content"] if block["type"] == "text")


def ref(text, label):
    return {"type": "ref", "ref": re.search(rf"{re.escape(label)} \[(ref_\d+)\]", text).group(1)}


@pytest.fixture(scope="session")
def site():
    server = serve(Site)
    yield f"http://localhost:{server.server_port}"
    server.shutdown()


@pytest.fixture
def panel(tmp_path):
    api = serve(Claude)
    Claude.requests.clear()
    Site.seen.clear()
    env = {**os.environ, "ANTHROPIC_API_KEY": "test", "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{api.server_port}",
           "NO_PROXY": "127.0.0.1,localhost", "PYTHONUNBUFFERED": "1"}
    server = subprocess.Popen([sys.executable, ROOT / "client/server.py"], env=env, stdout=subprocess.PIPE, text=True)
    assert "Listening" in server.stdout.readline()
    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(
            tmp_path, channel="chromium", headless=True, viewport=None,
            executable_path=os.environ.get("CHROME_PATH"),
            args=[f"--disable-extensions-except={ROOT}", f"--load-extension={ROOT}", "--no-proxy-server"],
        )
        worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker")
        page = context.new_page()
        page.goto(f"chrome-extension://{worker.url.split('/')[2]}/sidepanel/index.html")
        expect(page.locator("#connection-status")).to_have_text("Connected to Claude", timeout=15000)
        yield page
        context.close()
    server.terminate()
    server.wait()
    api.shutdown()


def run(panel, steps, ask=False, sites="localhost"):
    Claude.steps = steps
    panel.locator("#task-input").fill("Do it")
    panel.locator("#sites-input").fill(sites)
    panel.locator("#ask-input").set_checked(ask)
    panel.locator("#run-task").click()


def finished(panel, text):
    last = panel.locator("#logs .log-entry").last
    expect(last).to_have_class(re.compile("log-(success|warning|error)"), timeout=45000)
    assert text in last.inner_text()
    expect(panel.locator("#run-task")).to_be_visible()


def test_fills_in_a_form(panel, site):
    page = {}

    def fill(results):
        page["text"] = text = text_of(results[1])
        assert "hunter2" not in text and "filled" in text
        assert "invisible text" not in text and "Far below" not in text
        return [
            ("left_click", {"target": ref(text, 'textbox "Name"')}),
            ("type", {"text": "Zoé"}),
            ("form_input", {"target": ref(text, 'combobox "Size"'), "value": "Large"}),
            ("form_input", {"target": ref(text, 'checkbox "Gift"'), "value": True}),
            ("screenshot", {}),
        ]

    def send(results):
        assert not any(r.get("is_error") for r in results)
        image = base64.b64decode(results[4]["content"][0]["source"]["data"])
        (ROOT / "tests" / "last-screenshot.png").write_bytes(image)
        width, height = int.from_bytes(image[16:20]), int.from_bytes(image[20:24])
        assert image.startswith(b"\x89PNG") and 0 < max(width, height) <= 1280
        return [("left_click", {"target": ref(page["text"], 'button "Send"')}), ("get_page_text", {})]

    def check(results):
        assert "Thanks Zoé, Large, gift true" in text_of(results[1])
        return "The order is sent."

    run(panel, [[("navigate", {"url": f"{site}/"}), ("read_page", {})], fill, send, check])
    finished(panel, "The order is sent.")
    tool = Claude.requests[0]["tools"][0]
    assert tool["type"] == "browser_toolset_20260801"
    assert tool["configs"]["find"] == {"enabled": False}


def test_keys_and_scrolling(panel, site):
    def open_page(results):
        text = text_of(results[1])
        return [("left_click", {"target": ref(text, 'textbox "Name"')}), ("type", {"text": "wrong"}),
                ("key", {"text": "ctrl+a"}), ("key", {"text": "O K"}), ("key", {"text": "Enter"}),
                ("scroll", {"target": {"type": "coordinate", "x": 50, "y": 50}, "scroll_direction": "down",
                            "scroll_amount": 10}),
                ("get_page_text", {}), ("read_page", {"filter": "interactive"})]

    def check(results):
        assert "Thanks OK, Small" in text_of(results[6])
        assert 'textbox "Name"' not in text_of(results[7])  # scrolled away
        return "Finished."

    run(panel, [[("navigate", {"url": f"{site}/"}), ("read_page", {})], open_page, check])
    finished(panel, "Finished.")


def test_stays_on_the_allowed_sites(panel, site):
    private = site.replace("localhost", "127.0.0.1")

    def refused(results):
        assert results[0]["is_error"] and "not on a site the user allowed" in text_of(results[0])
        return [("navigate", {"url": "file:///etc/passwd"})]

    def refused_file(results):
        assert results[0]["is_error"]
        return [("navigate", {"url": f"{site}/"}), ("read_page", {})]

    def follow_redirect(results):
        return [("left_click", {"target": ref(text_of(results[1]), 'link "Leave"')}), ("get_page_text", {})]

    def check(results):
        assert "Order" in text_of(results[1])  # still on the allowed page
        return "Stayed."

    run(panel, [[("navigate", {"url": f"{private}/private"})], refused, refused_file, follow_redirect, check])
    finished(panel, "Stayed.")
    assert "localhost/redirect" in Site.seen
    assert "127.0.0.1/private" not in Site.seen


def test_only_sees_its_own_tabs(panel, site):
    def open_link(results):
        return [("left_click", {"target": ref(text_of(results[1]), 'link "More"')}), ("list_tabs", {})]

    def switch(results):
        tabs = results[1]["content"][0]["tabs"]
        assert [tab["url"] for tab in tabs] == [f"{site}/", f"{site}/second"]  # and not the panel's own page
        return [("switch_tab", {"tab_id": tabs[1]["tab_id"]}), ("get_page_text", {}),
                ("close_tab", {"tab_id": tabs[1]["tab_id"]}), ("get_page_text", {})]

    def check(results):
        assert "Content of /second" in text_of(results[1])
        assert "Order" in text_of(results[3])
        return "Tabs work."

    run(panel, [[("navigate", {"url": f"{site}/"}), ("read_page", {})], open_link, switch, check])
    finished(panel, "Tabs work.")


def test_asks_before_acting(panel, site):
    def click(results):
        return [("left_click", {"target": ref(text_of(results[1]), 'button "Send"')})]

    def again(results):
        assert results[0]["is_error"]
        return [("read_page", {})]

    def second(results):
        return [("left_click", {"target": ref(text_of(results[0]), 'button "Send"')}), ("get_page_text", {})]

    def check(results):
        assert "Thanks" in text_of(results[1])
        return "Allowed."

    run(panel, [[("navigate", {"url": f"{site}/"}), ("read_page", {})], click, again, second, check], ask=True)
    question = panel.locator("#question-text")
    expect(question).to_contain_text('left click on button "Send"', timeout=15000)
    panel.locator("#deny").click()
    expect(panel.locator("#question")).to_be_hidden()
    expect(question).to_contain_text("Send", timeout=15000)
    panel.locator("#allow").click()
    finished(panel, "Allowed.")


def test_stop(panel, site):
    run(panel, [[("navigate", {"url": f"{site}/"}), ("wait", {"duration": 30})], "Never"])
    expect(panel.locator("#logs")).to_contain_text("wait", timeout=15000)
    panel.locator("#stop-task").click()
    finished(panel, "Stopped.")
    assert len(Claude.requests) == 1


def test_web_pages_cannot_connect(panel):
    with socket.create_connection(("127.0.0.1", 8765)) as connection:
        connection.sendall(
            b"GET / HTTP/1.1\r\nHost: 127.0.0.1:8765\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n"
            b"Origin: https://evil.example\r\n\r\n"
        )
        assert b"403" in connection.recv(1024).splitlines()[0]
