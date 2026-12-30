"""Claude's browser toolset, carried out by the Chrome extension on the other end of a WebSocket."""

import asyncio
import itertools
import json

from anthropic.tools import ToolError
from anthropic.tools.browser import (
    BetaAsyncAbstractBrowserToolset20260801,
    BetaBrowserNavigateResult,
    BetaBrowserState,
    BetaScreenshotResult,
)

# Actions that only look, or move between the task's own tabs. Everything else can be put to the user first.
READ_ONLY = {
    "screenshot", "read_page", "get_page_text", "hover", "scroll", "scroll_to", "wait",
    "new_tab", "list_tabs", "switch_tab", "close_tab", "navigate",
}


class Extension:
    """Sends calls to the extension and waits for their results."""

    def __init__(self, websocket):
        self.websocket = websocket
        self.ids = itertools.count(1)
        self.pending = {}

    async def send(self, **message):
        await self.websocket.send(json.dumps(message))

    async def call(self, name, input=None, timeout=60):
        call_id = next(self.ids)
        future = self.pending[call_id] = asyncio.get_running_loop().create_future()
        try:
            await self.send(type="call", id=call_id, name=name, input=input or {})
            return await asyncio.wait_for(future, timeout)
        except asyncio.TimeoutError:
            raise ToolError(f"{name} got no answer from the browser in {timeout} seconds.") from None
        finally:
            del self.pending[call_id]

    def resolve(self, message):
        future = self.pending.get(message.get("id"))
        if future is None or future.done():
            return
        if "error" in message:
            future.set_exception(ToolError(message["error"]))
        else:
            future.set_result(message.get("value"))


def describe(name, input, label=None):
    """One line about an action, for the activity log and for approvals."""
    target = getattr(input, "target", None)
    if target is None:
        where = ""
    elif target.type == "ref":
        where = f" on {label or target.ref}"
    else:
        where = f" at ({target.x}, {target.y})"
    text = next((v for v in (getattr(input, k, None) for k in ("text", "value", "url")) if v is not None), None)
    what = "" if text is None else f': "{text}"'
    return f"{name.replace('_', ' ')}{where}{what}"


def tab_of(input):
    return {"tab_id": input.tab_id} if getattr(input, "tab_id", None) else {}


def forward(name):
    async def member(self, context, input):
        return await self.run(name, input)

    return member


class ExtensionBrowser(BetaAsyncAbstractBrowserToolset20260801):
    """The extension checks every page against the task's allowed sites, redirects included, so there is no
    url_policy here. Members missing from this class are reported to Claude as disabled."""

    def __init__(self, extension, ask):
        super().__init__(confirm=self.confirm_action if ask else None)
        self.extension = extension

    async def confirm_action(self, context):
        if context.member in READ_ONLY:
            return True
        label = None
        target = getattr(context.input, "target", None)
        if target is not None and target.type == "ref":
            label = await self.extension.call("label", {"ref": target.ref, **tab_of(context.input)})
        question = f"{describe(context.member, context.input, label)}\n{context.tab_url or ''}".strip()
        return await self.extension.call("ask", {"text": question}, timeout=600) is True

    async def run(self, name, input):
        await self.extension.send(type="log", text=describe(name, input), level="info")
        return await self.extension.call(name, input.model_dump(mode="json", exclude_none=True))

    async def _browser_state(self, context):
        state = await self.extension.call("state")
        return BetaBrowserState(tabs=state["tabs"], state_changes=state["changes"])

    async def navigate(self, context, input):
        page = await self.run("navigate", input)
        return BetaBrowserNavigateResult(url=page["url"], title=page["title"])

    async def screenshot(self, context, input):
        return BetaScreenshotResult(data=await self.run("screenshot", input), media_type="image/png")

    left_click = forward("left_click")
    right_click = forward("right_click")
    double_click = forward("double_click")
    triple_click = forward("triple_click")
    hover = forward("hover")
    scroll = forward("scroll")
    scroll_to = forward("scroll_to")
    type = forward("type")
    key = forward("key")
    form_input = forward("form_input")
    read_page = forward("read_page")
    get_page_text = forward("get_page_text")
    wait = forward("wait")
    new_tab = forward("new_tab")
    list_tabs = forward("list_tabs")
    switch_tab = forward("switch_tab")
    close_tab = forward("close_tab")
