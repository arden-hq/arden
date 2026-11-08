const { CURSOR_MOTION_SOURCE } = require("./vendor/shared.cjs");

/**
 * @typedef {import("./vendor/shared.cjs").CursorMotionModule} CursorMotionModule
 */

/**
 * @typedef {{
 *   theme: (theme: import("./browser-cursor-overlay.cjs").CursorTheme) => void,
 *   update: (update: { x: number, y: number, width: number, height: number, label: string, place: boolean }) => void,
 * }} CursorPageApi
 */

function cursorPage() {
  const node = /** @type {HTMLElement} */ (document.getElementById("cursor"));
  const glyph = /** @type {HTMLElement} */ (document.getElementById("glyph"));
  const tag = /** @type {HTMLElement} */ (document.getElementById("tag"));
  const { createCursorMotion, cursorTransforms } = /** @type {CursorMotionModule} */ (
    /** @type {any} */ (window).ArdenCursorMotion
  );

  const motion = createCursorMotion(
    (state) => {
      const transforms = cursorTransforms(state);
      node.style.transform = transforms.node;
      glyph.style.transform = transforms.glyph;
    },
    () => matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  /** @type {CursorPageApi} */
  const api = {
    theme(theme) {
      const style = document.documentElement.style;
      style.setProperty("--accent", theme.accent);
      style.setProperty("--on-accent", theme.onAccent);
      style.setProperty("--foreground", theme.foreground);
      style.setProperty("--tag-font", theme.font);
      style.setProperty("--tag-padding", theme.padding);
    },
    update({ x: nextX, y: nextY, width, height, label, place: first }) {
      if (tag.textContent !== label) tag.textContent = label;
      tag.hidden = label === "";
      if (width < 1 || height < 1) return;
      if (first) motion.place({ x: nextX, y: nextY });
      else motion.moveTo({ x: nextX, y: nextY }, { width, height });
    }
  };
  Object.assign(window, { arden: api });
  // before-mouse-event does not report the wheel, so the page tells main
  // (through its title) that the person turned it.
  window.addEventListener(
    "wheel",
    () => {
      document.title = `wheel ${Date.now()}`;
    },
    { passive: true, capture: true }
  );
}

const CSS = `
:root { color-scheme: light dark; --accent: #5b55ee; --on-accent: #fff; --foreground: #fff;
  --tag-font: 500 11px/1.1 -apple-system, BlinkMacSystemFont, sans-serif; --tag-padding: 4px 8px; }
html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; pointer-events: none; }
#cursor { position: absolute; top: 0; left: 0; width: 18px; height: 18px; will-change: transform; transform: translate3d(-40px, -40px, 0); }
#glyph { position: absolute; top: 0; left: 0; width: 18px; height: 18px; transform-origin: 2px 2px; will-change: transform; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 38%)); }
#glyph path { fill: var(--accent); stroke: var(--foreground); stroke-width: 0.9; stroke-linejoin: round; }
#tag { position: absolute; top: 10.6px; left: 10.6px; border-radius: 999px; padding: var(--tag-padding); color: var(--on-accent); background: var(--accent); font: var(--tag-font); white-space: nowrap; box-shadow: 0 1px 2px rgb(0 0 0 / 24%); -webkit-font-smoothing: antialiased; }
#tag[hidden] { display: none; }
`;

const HTML = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>${CSS}</style></head><body>
<span id="cursor" aria-hidden="true"><svg id="glyph" viewBox="0 0 18 18"><path d="M2.2 2.2 14.6 7.4A9.5 9.5 0 0 0 7.4 14.6Z"/></svg><span id="tag" hidden></span></span>
<script>${CURSOR_MOTION_SOURCE}</script>
<script>(${cursorPage.toString()})()</script>
</body></html>`;

const CURSOR_PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`;

module.exports = { CURSOR_PAGE_URL };
