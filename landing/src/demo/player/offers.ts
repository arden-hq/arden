import { pointerTo } from "./pointer";
import { Stopped } from "./timing";

const TEXT_SWAP = { duration: 240, easing: "cubic-bezier(0,0,.58,1)" } as const;

const blurIn = (node: Element | null) => node?.animate([{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }], TEXT_SWAP);

function settledLine(word: "Not now" | "Skip", title: string): string {
  const titled = `<span class="proposal-line__title">${title}</span>`;
  return word === "Not now"
    ? `<div class="proposal-line" data-proposal="p1" data-state="later"><span class="proposal-ring proposal-ring--offer proposal-ring--sm" aria-hidden="true"></span><span>Later:</span>${titled}<button type="button">Show</button></div>`
    : `<div class="proposal-line" data-proposal="p1" data-state="skipped"><span>Skipped:</span>${titled}<button type="button">Undo</button></div>`;
}

export function waitForStep(root: HTMLElement, selector: string, signal: AbortSignal, idleMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    let touched = false;
    let saved: string | undefined;
    const finish = (error?: Stopped) => {
      clearTimeout(idle);
      root.removeEventListener("click", onClick);
      signal.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => finish(new Stopped());
    const idle = setTimeout(() => {
      if (touched) return;
      root.removeEventListener("click", onClick);
      pointerTo(root, selector, signal).then(() => finish(), () => finish(new Stopped()));
    }, idleMs);
    if (/destination-link/.test(selector))
      root.querySelector(selector)?.addEventListener(
        "mouseenter",
        () => {
          if (touched) return;
          touched = true;
          finish();
        },
        { once: true },
      );

    function onClick(event: MouseEvent) {
      touched = true;
      const target = event.target instanceof Element ? event.target : null;
      const block = target?.closest(".proposal-block");
      if (target?.closest(selector) && !block) return finish();
      const button = target?.closest("button");
      if (!block || !button) return;
      const word = button.textContent?.trim();
      const title = block.querySelector(".proposal-offer__title b, .proposal-line__title")?.textContent ?? "";
      if (word === "Start") return finish();
      if (word === "Not now" || word === "Skip") {
        saved = block.innerHTML;
        block.innerHTML = settledLine(word, title);
        blurIn(block.firstElementChild);
        return;
      }
      if ((word === "Show" || word === "Undo") && saved !== undefined) {
        block.innerHTML = saved;
        saved = undefined;
        blurIn(block.firstElementChild);
      }
    }
    root.addEventListener("click", onClick);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
