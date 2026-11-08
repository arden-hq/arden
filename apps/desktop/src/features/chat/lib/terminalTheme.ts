import type { ITheme } from "@xterm/xterm";

/** The drawer's colors as xterm can read them. A token is stored as written
 *  (`--paper` is `light-dark(…)`, which xterm cannot parse and draws black),
 *  so each one is resolved through a probe element's computed color. */
function terminalTheme(element: HTMLElement): ITheme {
  const probe = document.createElement("span");
  probe.style.display = "none";
  element.append(probe);
  const color = (token: string): string => {
    probe.style.color = `var(${token})`;
    return getComputedStyle(probe).color;
  };
  const theme = {
    background: color("--paper"),
    foreground: color("--ink"),
    cursor: color("--ink"),
    selectionBackground: color("--line-strong")
  };
  probe.remove();
  return theme;
}

export type TerminalThemeFollower = {
  setActive: (active: boolean) => void;
  dispose: () => void;
};

/** Apply the initial theme before output is parsed. Subscription pauses keep
 * the applied identity: reapplying an unchanged theme resets program colors. */
export function followTerminalTheme({
  element,
  apply,
  active = true
}: {
  element: HTMLElement;
  apply: (theme: ITheme) => void;
  active?: boolean;
}): TerminalThemeFollower {
  let applied = "";
  let frame = 0;
  let tracking = active;
  const update = () => {
    frame = 0;
    const next = terminalTheme(element);
    const key = JSON.stringify(next);
    if (key === applied) return;
    applied = key;
    apply(next);
  };
  const observer = new MutationObserver(() => {
    if (!frame) frame = requestAnimationFrame(update);
  });
  const media = matchMedia("(prefers-color-scheme: dark)");
  const observe = () => {
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "style"]
    });
    media.addEventListener("change", update);
  };
  const stop = () => {
    observer.disconnect();
    media.removeEventListener("change", update);
    cancelAnimationFrame(frame);
    frame = 0;
  };
  update();
  if (tracking) observe();
  return {
    setActive(next) {
      if (next === tracking) return;
      tracking = next;
      if (!next) {
        stop();
        return;
      }
      update();
      observe();
    },
    dispose: stop
  };
}
