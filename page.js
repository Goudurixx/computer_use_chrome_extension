// Runs inside the page, in an isolated world the page's own scripts cannot see.
// background.js injects it as source text, so it must not use anything from outside.

export function installPageTools() {
  if (globalThis.agent) return;

  const MAX_CHARS = 50000;
  const refs = new Map();
  const ids = new WeakMap();

  const ROLES = {
    A: "link", BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", IMG: "image",
    NAV: "navigation", MAIN: "main", HEADER: "banner", FOOTER: "contentinfo", FORM: "form",
    UL: "list", OL: "list", LI: "listitem", TABLE: "table", TR: "row", TD: "cell", TH: "columnheader",
    H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading",
    SUMMARY: "button", DIALOG: "dialog", IFRAME: "iframe",
  };
  const INPUT_ROLES = {
    checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button",
    image: "button", range: "slider", search: "searchbox", number: "spinbutton",
  };
  const INTERACTIVE = new Set([
    "link", "button", "combobox", "textbox", "checkbox", "radio", "slider", "searchbox",
    "spinbutton", "switch", "tab", "menuitem", "option",
  ]);

  const clean = (text) => (text || "").replace(/\s+/g, " ").trim();

  function refOf(el) {
    if (!ids.has(el)) {
      const id = `ref_${refs.size + 1}`;
      ids.set(el, id);
      refs.set(id, new WeakRef(el));
    }
    return ids.get(el);
  }

  function resolve(ref) {
    const el = refs.get(ref)?.deref();
    if (!el || !el.isConnected) {
      throw new Error(`${ref} is stale or not found on the current page. Re-read the page to get fresh references.`);
    }
    return el;
  }

  function roleOf(el) {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit.split(" ")[0];
    if (el.tagName === "INPUT") return INPUT_ROLES[el.type] || "textbox";
    if (el.tagName === "A" && !el.hasAttribute("href")) return null;
    return ROLES[el.tagName] || (el.isContentEditable && !el.parentElement?.isContentEditable ? "textbox" : null);
  }

  function nameOf(el, role) {
    const labelledBy = (el.getAttribute("aria-labelledby") || "")
      .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.innerText).join(" ");
    const isField = ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName);
    return clean(
      labelledBy || el.getAttribute("aria-label") || el.labels?.[0]?.innerText ||
      el.getAttribute("alt") || el.getAttribute("placeholder") ||
      (role === "button" && el.tagName === "INPUT" ? el.value : "") ||
      (!isField && (INTERACTIVE.has(role) || role === "heading") ? el.innerText : "") ||
      el.getAttribute("title") || el.getAttribute("name")
    ).slice(0, 200);
  }

  function stateOf(el, role) {
    const state = [];
    if (el.tagName === "SELECT") {
      state.push(`value="${clean(el.selectedOptions[0]?.text)}"`);
      state.push(`options=[${[...el.options].slice(0, 30).map((o) => clean(o.text)).join(" | ")}]`);
    } else if (role === "checkbox" || role === "radio" || role === "switch") {
      const checked = el.checked ?? el.getAttribute("aria-checked") === "true";
      state.push(checked ? "checked" : "unchecked");
    } else if (el.type === "password") {
      state.push(el.value ? "filled" : "empty"); // never report the password itself
    } else if ((el.tagName === "INPUT" && role !== "button") || el.tagName === "TEXTAREA") {
      state.push(`value="${clean(el.value).slice(0, 200)}"`);
    }
    if (el.disabled) state.push("disabled");
    return state.length ? ` ${state.join(" ")}` : "";
  }

  function isInViewport(el) {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  function readPage({ filter, depth = 15, ref } = {}) {
    const lines = [];
    let chars = 0;
    let truncated = false;

    function emit(level, line) {
      const text = "  ".repeat(level) + line;
      if (chars + text.length > MAX_CHARS - 200) {
        truncated = true;
        return;
      }
      chars += text.length + 1;
      lines.push(text);
    }

    function visit(node, level) {
      if (truncated || level > depth) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const text = clean(node.data);
        if (!text || filter === "interactive") return;
        const range = document.createRange();
        range.selectNodeContents(node);
        if (filter === "all" || isInViewport(range)) emit(level, `text "${text.slice(0, 500)}"`);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"].includes(node.tagName)) return;
      if (node.getAttribute("aria-hidden") === "true") return;
      const boxless = getComputedStyle(node).display === "contents";
      if (!boxless && !node.checkVisibility({ visibilityProperty: true })) return;

      const role = roleOf(node);
      const interactive = INTERACTIVE.has(role);
      const shown = role && (filter !== "interactive" || interactive) && (filter === "all" || isInViewport(node));
      if (shown) {
        const name = nameOf(node, role);
        emit(level, `${role}${name ? ` "${name}"` : ""} [${refOf(node)}]${stateOf(node, role)}`);
      }
      if (interactive || role === "heading") {
        // The name already holds the text. Only look for controls nested inside.
        for (const child of node.children) if (child.querySelector?.("a[href],button,input") || roleOf(child)) visit(child, level + 1);
        return;
      }
      const next = shown ? level + 1 : level;
      for (const child of (node.shadowRoot || node).childNodes) visit(child, next);
    }

    visit(ref ? resolve(ref) : document.body, 0);
    if (truncated) lines.push(`[Output cut at ${MAX_CHARS} characters. Pass ref or a smaller depth to read less.]`);
    return lines.join("\n") || "(nothing to show here, try filter \"all\")";
  }

  function pageText() {
    const text = document.body.innerText.trim();
    return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 100)}\n[Text cut at ${MAX_CHARS} characters.]` : text || "(no text)";
  }

  function scrollTo(ref) {
    resolve(ref).scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }

  // Centre of an element in viewport pixels, once scrolled into view
  function pointOf(ref) {
    const el = resolve(ref);
    if (!isInViewport(el)) scrollTo(ref);
    const r = el.getClientRects()[0];
    if (!r || !r.width || !r.height) throw new Error(`${ref} has no visible area to click.`);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }

  function formInput(ref, value) {
    const el = resolve(ref);
    if (el.disabled || el.readOnly) throw new Error(`${ref} is disabled or read-only.`);
    if (el.type === "checkbox" || el.type === "radio") {
      if (el.checked !== Boolean(value)) el.click();
      return;
    }
    if (el.tagName === "SELECT") {
      const wanted = clean(String(value)).toLowerCase();
      const option = [...el.options].find((o) => o.value === String(value) || clean(o.text).toLowerCase() === wanted);
      if (!option) throw new Error(`${ref} has no option "${value}".`);
      el.value = option.value;
    } else if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      // The prototype's setter: frameworks such as React override the one on the element
      const proto = el.tagName === "INPUT" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      el.focus();
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, String(value));
    } else {
      throw new Error(`${ref} is not a form field. Click it and use type instead.`);
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function label(ref) {
    const el = resolve(ref);
    const role = roleOf(el) || el.tagName.toLowerCase();
    return `${role} "${nameOf(el, role).slice(0, 80)}"`;
  }

  globalThis.agent = { label, readPage, pageText, scrollTo, pointOf, formInput };
}
