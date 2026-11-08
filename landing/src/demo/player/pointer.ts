import { checkpoint, pause, wait } from "./timing";


const POINTER_SVG =
  '<svg width="22" height="28" viewBox="0 0 22 28"><path d="M2 2v20l5.2-4.8 3.6 8.3 3.4-1.5-3.6-8.1H18z" fill="#000" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
const GLIDE = "cubic-bezier(.3,.1,.2,1)";
const PRESS = [{ transform: "scale(1)" }, { transform: "scale(.86)" }, { transform: "scale(1)" }];

interface Glide {
  readonly from: { readonly x: number; readonly y: number };
  readonly at: (box: DOMRect) => { x: number; y: number };
  readonly ms: number;
}

async function glideTo(target: Element, glide: Glide): Promise<HTMLDivElement> {
  const pointer = document.createElement("div");
  pointer.innerHTML = POINTER_SVG;
  Object.assign(pointer.style, { position: "fixed", zIndex: "1000", left: "0", top: "0", pointerEvents: "none", filter: "drop-shadow(0 1px 1px rgb(0 0 0 / 30%))" });
  document.body.append(pointer);
  pointer.firstElementChild?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  const from = { x: innerWidth * glide.from.x, y: innerHeight * glide.from.y };
  const to = glide.at(target.getBoundingClientRect());
  await pointer.animate([{ transform: `translate(${from.x}px, ${from.y}px)` }, { transform: `translate(${to.x}px, ${to.y}px)` }], { duration: glide.ms, easing: GLIDE, fill: "forwards" }).finished;
  return pointer;
}

function leave(pointer: HTMLDivElement, delay: number): void {
  pointer.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, delay, fill: "forwards" }).finished.then(() => pointer.remove());
}

export async function pointerTo(root: ParentNode, selector: string, signal: AbortSignal): Promise<void> {
  const target = root.querySelector(selector);
  if (!target) return;
  const pointer = await glideTo(target, {
    from: { x: 0.6, y: 0.62 },
    at: (box) => ({ x: box.left + Math.min(box.width * 0.4, 60), y: box.top + box.height * 0.55 }),
    ms: 650,
  });
  if (signal.aborted) pointer.remove();
  checkpoint(signal);
  if (!/destination-link/.test(selector)) {
    pointer.firstElementChild?.animate(PRESS, { duration: 200 });
    target.animate([{ transform: "scale(1)" }, { transform: "scale(.97)" }, { transform: "scale(1)" }], { duration: 200 });
  }
  await pause(220, signal);
  leave(pointer, 700);
}

export async function pointerClick(root: ParentNode, selector: string, tip: string, signal: AbortSignal): Promise<void> {
  const target = root.querySelector(selector);
  if (!target) return;
  const pointer = await glideTo(target, {
    from: { x: 0.55, y: 0.45 },
    at: (box) => ({ x: box.left + box.width * 0.45, y: box.top + box.height * 0.55 }),
    ms: 800,
  });
  const box = target.getBoundingClientRect();
  const tooltip = document.createElement("div");
  tooltip.className = "arden-tooltip";
  tooltip.setAttribute("role", "tooltip");
  tooltip.textContent = tip;
  Object.assign(tooltip.style, { position: "fixed", visibility: "hidden" });
  document.body.append(tooltip);
  const size = tooltip.getBoundingClientRect();
  Object.assign(tooltip.style, { left: `${Math.max(8, box.left + box.width / 2 - size.width / 2)}px`, top: `${box.top - size.height - 8}px`, visibility: "visible" });
  tooltip.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 });
  try {
    await wait(1300, signal);
    pointer.firstElementChild?.animate(PRESS, { duration: 200 });
    target.animate([{ transform: "scale(1)" }, { transform: "scale(.96)" }, { transform: "scale(1)" }], { duration: 200 });
    await wait(220, signal);
  } finally {
    tooltip.remove();
    leave(pointer, 500);
  }
}
