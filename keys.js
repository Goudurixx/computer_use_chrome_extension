// "ctrl+a" or "Backspace Backspace" to the parameters of Input.dispatchKeyEvent

const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, super: 4, shift: 8 };

const NAMED = {
  enter: ["Enter", 13, "\r"], return: ["Enter", 13, "\r"], tab: ["Tab", 9], escape: ["Escape", 27],
  esc: ["Escape", 27], backspace: ["Backspace", 8], delete: ["Delete", 46], space: [" ", 32, " ", "Space"],
  up: ["ArrowUp", 38], down: ["ArrowDown", 40], left: ["ArrowLeft", 37], right: ["ArrowRight", 39],
  arrowup: ["ArrowUp", 38], arrowdown: ["ArrowDown", 40], arrowleft: ["ArrowLeft", 37], arrowright: ["ArrowRight", 39],
  home: ["Home", 36], end: ["End", 35], pageup: ["PageUp", 33], pagedown: ["PageDown", 34],
  page_up: ["PageUp", 33], page_down: ["PageDown", 34],
};

export function parseKeys(text) {
  return text.trim().split(/\s+/).map((chord) => {
    const parts = chord === "+" ? ["+"] : chord.split("+");
    const name = parts.pop() || "+";
    let modifiers = 0;
    for (const part of parts.filter(Boolean)) {
      const bit = MODIFIERS[part.toLowerCase()];
      if (!bit) throw new Error(`Unknown modifier: ${part}`);
      modifiers |= bit;
    }
    const shortcut = modifiers & ~8; // with only shift held, the key still types
    const named = NAMED[name.toLowerCase()];
    if (named) {
      const [key, keyCode, typed, code = key] = named;
      return { key, code, modifiers, windowsVirtualKeyCode: keyCode, ...(typed && !shortcut && { text: typed }) };
    }
    if ([...name].length !== 1) throw new Error(`Unknown key: ${name}`);
    const key = modifiers & 8 ? name.toUpperCase() : name;
    const upper = name.toUpperCase();
    const isAlphanumeric = /^[A-Z0-9]$/.test(upper);
    return {
      key,
      modifiers,
      ...(isAlphanumeric && {
        code: /\d/.test(upper) ? `Digit${upper}` : `Key${upper}`,
        windowsVirtualKeyCode: upper.charCodeAt(0),
      }),
      ...(!shortcut && { text: key }),
      ...(shortcut && upper === "A" && { commands: ["selectAll"] }),
    };
  });
}
