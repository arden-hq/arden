import { spaceHue } from "@/components/domain/space-mark/spacePalette";

export function windowHtml(host: HTMLElement, exclude: ReadonlySet<Element>): string {
  const portals = [...document.body.children].filter((el) => el !== host && !exclude.has(el) && el.tagName !== "SCRIPT" && (el.innerHTML.trim() !== "" || el.hasAttribute("data-shared-modal-scrim")));
  const wrap = document.createElement("div");
  for (const el of portals) wrap.append(el.cloneNode(true));
  return settledHtml(host) + (portals.length > 0 ? settledHtml(wrap) : "");
}

export function settledHtml(node: HTMLElement): string {
  const clone = document.createElement("div");
  clone.innerHTML = node.innerHTML;
  for (const leaving of clone.querySelectorAll("[data-leaving], .surface-panel[aria-hidden='true'][inert], [data-peek-state='closing']")) leaving.remove();
  for (const layer of clone.querySelectorAll<HTMLElement>("span.inline-flex.min-w-0.max-w-full.items-center[style]"))
    if ((layer.getAttribute("style") ?? "").includes("opacity"))
      layer.setAttribute("style", "position: relative; left: 0px; top: 0px; opacity: 1; transform: translateY(0%); filter: blur(0px);");
  for (const layer of clone.querySelectorAll<HTMLElement>("[style*='filter: blur(']")) {
    const style = layer.getAttribute("style") ?? "";
    if (style.includes("backdrop-filter")) continue;
    if (!/opacity: 0\.|opacity: 0;/.test(style) && !/blur\((?!0px)/.test(style)) continue;
    layer.setAttribute(
      "style",
      style.replace(/opacity: [0-9.e-]+/, "opacity: 1").replace(/filter: blur\([^)]*\)/, "filter: blur(0px)").replace(/transform: translateY\([^)]*\)/, "transform: none")
    );
  }
  paintMarks(clone);
  settleAskDock(clone);
  settleOpenLayers(clone);
  settleOpenSections(clone);
  return unmeasured(clone.innerHTML);
}

function settleOpenLayers(root: HTMLElement): void {
  for (const layer of root.querySelectorAll<HTMLElement>("[data-overlay-state='open'], [data-peek-state='open'], .board-approval-stack__deck > [style]:has(.board-approval-card:not([aria-hidden='true']))")) {
    for (const el of [layer, ...layer.querySelectorAll<HTMLElement>("[style]")]) {
      const style = el.getAttribute("style");
      if (style === null || !/opacity: 0|transform:|scale\(|translate/.test(style)) continue;
      el.setAttribute(
        "style",
        style
          .replace(/opacity: [0-9.e-]+/, "opacity: 1")
          .replace(/transform: [^;]+/, "transform: none")
          .replace(/filter: blur\([^)]*\)/, "filter: blur(0px)")
          .replace(/clip-path: [^;]+/, "clip-path: none")
      );
    }
  }
}

function unmeasured(html: string): string {
  return html
    .replace(/(class="model-picker__lane composer-model-trigger__effort") style="width: 0px;"/g, "$1")
    .replace(/--chat-(?:bottom|stage)-h: 0px; ?/g, "")
    .replace(/ style=" *"/g, "")
    .replace(/(class="nested-views__shell"[^>]*?) style="width: 0px; height: 0px;"/g, "$1")
    .replace(/url\(&quot;[^&]*\/components\/ui\/dot-loader\//g, "url(&quot;/demo/dot-loader/")
    .replace(/<button[^>]*class="board-chat__jump[^"]*"[^>]*>[\s\S]*?<\/button>/, "");
}

function settleOpenSections(root: HTMLElement): void {
  for (const layer of root.querySelectorAll<HTMLElement>("[data-collapse-moving]:not([hidden]):not([aria-hidden='true'])")) {
    if (layer.style.height === "0px") layer.style.height = "auto";
    layer.style.opacity = "1";
  }
  for (const section of root.querySelectorAll(".panel-section")) {
    if (!section.querySelector(".panel-section__head[aria-expanded='true']")) continue;
    const body = section.querySelector<HTMLElement>(".panel-section__body");
    for (let node = body?.parentElement; node && node !== section; node = node.parentElement)
      if (node.style.height === "0px") node.style.height = "auto";
  }
}

function paintMarks(root: HTMLElement): void {
  for (const mark of root.querySelectorAll<HTMLElement>(".space-mark")) {
    const pool = mark.querySelector("canvas.space-mark__pool");
    if (!pool) continue;
    const [r = 0, g = 0, b = 0] = spaceHue(mark.dataset.spaceKey ?? "").light.map((channel) => Math.round(channel * 255));
    const orb = document.createElement("span");
    orb.className = "space-mark__pool";
    orb.setAttribute(
      "style",
      `inset:0;width:100%;height:100%;border-radius:50%;background:radial-gradient(circle at 34% 30%,rgb(255 255 255 / 85%),rgb(${r} ${g} ${b}) 55%,rgb(${Math.round(r * 0.82)} ${Math.round(g * 0.82)} ${Math.round(b * 0.82)}));box-shadow:0 0 0 0.5px rgb(0 0 0 / 8%) inset`
    );
    pool.replaceWith(orb);
  }
}

function settleAskDock(root: HTMLElement): void {
  for (const layer of root.querySelectorAll<HTMLElement>(".ask-dock__layer")) layer.setAttribute("hidden", "");
  for (const dock of root.querySelectorAll<HTMLElement>(".ask-dock[data-open='true']")) {
    dock.setAttribute("style", "height: auto; margin-bottom: var(--space-2);");
    const card = dock.querySelector<HTMLElement>(".ask-dock__card");
    card?.setAttribute("style", "position: relative; clip-path: none; background: var(--card); box-shadow: var(--shadow-3);");
  }
}
