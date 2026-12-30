// The browser side of Claude's browser toolset: one method per action Claude can call.
// Works only in tabs the task opened, and only on the sites the user listed.

import { installPageTools } from "./page.js";
import { isAllowed, normalizeUrl } from "./sites.js";
import { parseKeys } from "./keys.js";

const MAX_IMAGE_SIDE = 1280; // Claude's coordinates are in screenshot pixels
const LOAD_TIMEOUT_MS = 30000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class Browser {
  constructor({ sites, onStop }) {
    this.sites = sites;
    this.onStop = onStop;
    this.tabs = new Set();
    this.attached = new Map(); // tab id to the id of its main frame
    this.active = null;
    this.changes = []; // reported to Claude once, with the next result
    this.listeners = [
      [chrome.tabs.onCreated, (tab) => this.#onTabCreated(tab)],
      [chrome.tabs.onRemoved, (tabId) => this.forgetTab(tabId)],
      [chrome.debugger.onEvent, (source, method, params) => this.#onEvent(source.tabId, method, params)],
      [chrome.debugger.onDetach, (source, reason) => this.#onDetach(source.tabId, reason)],
    ];
    for (const [event, listener] of this.listeners) event.addListener(listener);
  }

  async call(name, input) {
    if (!Object.hasOwn(ACTIONS, name)) throw new Error(`Unknown action: ${name}`);
    const tabId = input.tab_id === undefined ? this.active : this.#ownTab(input.tab_id);
    if (tabId === null && name !== "new_tab" && name !== "list_tabs") throw new Error("No tab is open. Call new_tab first.");
    return ACTIONS[name](this, tabId, input);
  }

  async state() {
    const tabs = [];
    for (const id of this.tabs) {
      const tab = await chrome.tabs.get(id).catch(() => null);
      if (tab) tabs.push(this.describe(tab));
    }
    const changes = this.changes;
    this.changes = [];
    return { tabs, changes };
  }

  describe(tab) {
    // A page outside the listed sites must not leak its title or address
    const url = tab.url || tab.pendingUrl || "";
    const visible = url === "about:blank" || isAllowed(url, this.sites);
    return {
      tab_id: String(tab.id),
      title: visible ? tab.title || "" : "",
      url: visible ? url : "about:blank",
      active: tab.id === this.active,
    };
  }

  async openTab() {
    const tab = await chrome.tabs.create({ url: "about:blank", active: true });
    this.tabs.add(tab.id);
    this.active = tab.id;
    await this.attach(tab.id);
    return this.describe(await chrome.tabs.get(tab.id));
  }

  async close() {
    for (const [event, listener] of this.listeners) event.removeListener(listener);
    for (const tabId of this.attached.keys()) await chrome.debugger.detach({ tabId }).catch(() => {});
    this.attached.clear();
  }

  async attach(tabId) {
    if (this.attached.has(tabId)) return;
    await chrome.debugger.attach({ tabId }, "1.3");
    const { frameTree } = await this.send(tabId, "Page.getFrameTree");
    this.attached.set(tabId, frameTree.frame.id);
    await this.send(tabId, "Page.enable");
    await this.send(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    // Every page load, redirects included, goes through #onEvent first
    await this.send(tabId, "Fetch.enable", { patterns: [{ resourceType: "Document" }] });
  }

  send(tabId, method, params = {}) {
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  /** The page must be on a listed site before anything is read from it or done to it. */
  async checkPage(tabId) {
    const { url } = await chrome.tabs.get(tabId);
    if (url !== "about:blank" && !isAllowed(url, this.sites)) {
      throw new Error("This tab is not on a site the user allowed for this task.");
    }
  }

  async inPage(tabId, expression) {
    await this.checkPage(tabId);
    const { executionContextId } = await this.send(tabId, "Page.createIsolatedWorld", {
      frameId: this.attached.get(tabId),
      worldName: "claude-browser-agent",
    });
    const { result, exceptionDetails } = await this.send(tabId, "Runtime.evaluate", {
      contextId: executionContextId,
      expression: `(${installPageTools})(); ${expression}`,
      returnByValue: true,
    });
    if (exceptionDetails) {
      const text = exceptionDetails.exception?.description || exceptionDetails.text;
      throw new Error(text.split("\n")[0].replace(/^Error: /, ""));
    }
    return result.value;
  }

  async viewport(tabId) {
    const { cssVisualViewport: view } = await this.send(tabId, "Page.getLayoutMetrics");
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(view.clientWidth, view.clientHeight));
    return { view, scale };
  }

  /** Viewport position, in CSS pixels, of a reference or of a point on a screenshot. */
  async point(tabId, target) {
    if (target.type === "ref") return this.inPage(tabId, `agent.pointOf(${JSON.stringify(target.ref)})`);
    await this.checkPage(tabId);
    const { view, scale } = await this.viewport(tabId);
    const [x, y] = [target.x / scale, target.y / scale];
    if (x < 0 || y < 0 || x >= view.clientWidth || y >= view.clientHeight) {
      throw new Error(`(${target.x}, ${target.y}) is outside the viewport.`);
    }
    return { x, y };
  }

  mouse(tabId, type, point, extra = {}) {
    return this.send(tabId, "Input.dispatchMouseEvent", { type, ...point, ...extra });
  }

  /** Name of an element, for the user to read before allowing an action on it. */
  label(tabId, ref) {
    return this.inPage(tabId, `agent.label(${JSON.stringify(ref)})`);
  }

  /** Gives the page time to react, and to load if the action started a navigation. */
  async settle(tabId) {
    await sleep(300);
    const deadline = Date.now() + LOAD_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || tab.status === "complete") return true;
      await sleep(100);
    }
    return false;
  }

  #ownTab(id) {
    const tabId = Number(id);
    if (!this.tabs.has(tabId)) throw new Error(`No tab with tab_id ${id}. Call list_tabs to see the tabs.`);
    return tabId;
  }

  async #onTabCreated(tab) {
    // Links that open a new tab from one of ours. The user's other tabs are never touched.
    if (!this.tabs.has(tab.openerTabId)) return;
    this.tabs.add(tab.id);
    this.changes.push({ type: "tab_opened", tab_id: String(tab.id) });
    await this.attach(tab.id).catch(() => this.tabs.delete(tab.id));
  }

  forgetTab(tabId) {
    this.attached.delete(tabId);
    if (!this.tabs.delete(tabId)) return;
    if (this.active === tabId) this.active = [...this.tabs].at(-1) ?? null;
  }

  #onDetach(tabId, reason) {
    if (!this.attached.delete(tabId)) return;
    // The user pressed Cancel on Chrome's "started debugging this browser" bar
    if (reason === "canceled_by_user") this.onStop();
  }

  async #onEvent(tabId, method, params) {
    if (!this.attached.has(tabId)) return;
    if (method === "Fetch.requestPaused") {
      // Do not send the page anything else here: it answers nothing while its load is on hold
      const isPage = params.frameId === this.attached.get(tabId);
      if (!isPage || isAllowed(params.request.url, this.sites)) {
        await this.send(tabId, "Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
      } else {
        this.changes.push({ type: "navigation_refused" });
        await this.send(tabId, "Fetch.failRequest", {
          requestId: params.requestId,
          errorReason: "Aborted", // stays on the current page
        }).catch(() => {});
      }
    }
    if (method === "Page.javascriptDialogOpening") {
      const leaving = params.type === "beforeunload";
      if (!leaving) this.changes.push({ type: "dialog_dismissed", kind: params.type, message: params.message });
      await this.send(tabId, "Page.handleJavaScriptDialog", { accept: leaving }).catch(() => {});
    }
  }
}

function click(button, clickCount) {
  return async (browser, tabId, { target, modifiers }) => {
    const point = await browser.point(tabId, target);
    const extra = { button, modifiers: modifiers ? parseKeys(`${modifiers}+a`)[0].modifiers : 0 };
    await browser.mouse(tabId, "mouseMoved", point, { modifiers: extra.modifiers });
    for (let count = 1; count <= clickCount; count++) {
      await browser.mouse(tabId, "mousePressed", point, { ...extra, clickCount: count });
      await browser.mouse(tabId, "mouseReleased", point, { ...extra, clickCount: count });
    }
    await browser.settle(tabId);
  };
}

const ACTIONS = {
  async navigate(browser, tabId, { url }) {
    if (url === "back") await chrome.tabs.goBack(tabId);
    else if (url === "forward") await chrome.tabs.goForward(tabId);
    else if (url === "reload") await chrome.tabs.reload(tabId);
    else {
      const target = normalizeUrl(url);
      if (!isAllowed(target, browser.sites)) {
        throw new Error(`${url} is not on a site the user allowed. Allowed: ${browser.sites.join(", ")}`);
      }
      const { errorText } = await browser.send(tabId, "Page.navigate", { url: target });
      if (errorText) throw new Error(`Could not open ${url}: ${errorText}`);
    }
    if (!(await browser.settle(tabId))) throw new Error(`${url} did not finish loading in 30 seconds.`);
    await browser.checkPage(tabId);
    const tab = await chrome.tabs.get(tabId);
    return { url: tab.url, title: tab.title };
  },

  async screenshot(browser, tabId) {
    await browser.checkPage(tabId);
    const { view, scale } = await browser.viewport(tabId);
    const { result } = await browser.send(tabId, "Runtime.evaluate", { expression: "devicePixelRatio" });
    const { data } = await browser.send(tabId, "Page.captureScreenshot", {
      format: "png",
      clip: {
        x: view.pageX,
        y: view.pageY,
        width: view.clientWidth,
        height: view.clientHeight,
        scale: scale / result.value,
      },
    });
    return data;
  },

  left_click: click("left", 1),
  right_click: click("right", 1),
  double_click: click("left", 2),
  triple_click: click("left", 3),

  async hover(browser, tabId, { target }) {
    await browser.mouse(tabId, "mouseMoved", await browser.point(tabId, target));
    await browser.settle(tabId);
  },

  async scroll(browser, tabId, { target, scroll_direction: direction, scroll_amount: amount = 3 }) {
    const [x, y] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction];
    const point = await browser.point(tabId, target);
    await browser.mouse(tabId, "mouseWheel", point, { deltaX: x * amount * 100, deltaY: y * amount * 100 });
    await browser.settle(tabId);
  },

  async scroll_to(browser, tabId, { target }) {
    await browser.inPage(tabId, `agent.scrollTo(${JSON.stringify(target.ref)})`);
  },

  async type(browser, tabId, { text }) {
    await browser.checkPage(tabId);
    await browser.send(tabId, "Input.insertText", { text });
    await browser.settle(tabId);
  },

  async key(browser, tabId, { text, repeat = 1 }) {
    const keys = parseKeys(text);
    for (let i = 0; i < repeat; i++) {
      for (const key of keys) {
        await browser.checkPage(tabId);
        await browser.send(tabId, "Input.dispatchKeyEvent", { type: key.text ? "keyDown" : "rawKeyDown", ...key });
        await browser.send(tabId, "Input.dispatchKeyEvent", { ...key, type: "keyUp", text: undefined, commands: undefined });
      }
    }
    await browser.settle(tabId);
  },

  async form_input(browser, tabId, { target, value }) {
    await browser.inPage(tabId, `agent.formInput(${JSON.stringify(target.ref)}, ${JSON.stringify(value)})`);
    await browser.settle(tabId);
  },

  read_page: (browser, tabId, { filter, depth, ref }) =>
    browser.inPage(tabId, `agent.readPage(${JSON.stringify({ filter, depth, ref })})`),

  get_page_text: (browser, tabId) => browser.inPage(tabId, "agent.pageText()"),

  label: (browser, tabId, { ref }) => browser.label(tabId, ref),

  wait: (browser, tabId, { duration }) => sleep(duration * 1000),

  new_tab: (browser) => browser.openTab(),

  list_tabs: async (browser) => (await browser.state()).tabs,

  async switch_tab(browser, tabId) {
    await chrome.tabs.update(tabId, { active: true });
    browser.active = tabId;
    return browser.describe(await chrome.tabs.get(tabId));
  },

  async close_tab(browser, tabId) {
    await chrome.tabs.remove(tabId);
    browser.forgetTab(tabId);
  },
};
