import morphdom from "morphdom";
import type { MacBridge } from "../bridge";
import { homeGallery } from "./homeGallery";
import { RunLoader, workOf } from "./runLoader";


const DRIFT = { duration: 420, easing: "cubic-bezier(.45,0,.55,1)" } as const;
const ROUTE_FADE = { duration: 180, easing: "cubic-bezier(.25,.1,.25,1)" } as const;

const SCENE_FADE = { duration: 320, easing: "cubic-bezier(.25,.1,.25,1)" } as const;

interface Route {
  readonly kind: string;
  readonly turns: readonly string[];
}

function routeOf(scope: ParentNode): Route {
  const main = scope.querySelector<HTMLElement>("#board-shell-content");
  const turns = [...scope.querySelectorAll<HTMLElement>("[data-turn-id]")].flatMap((node) => node.dataset.turnId ?? []);
  return { kind: main?.dataset.workspace ?? "", turns };
}

function routeChanged(a: Route, b: Route): boolean {
  if (a.kind !== b.kind) return true;
  if (a.turns.length === 0 || b.turns.length === 0) return false;
  return !a.turns.some((turn) => b.turns.includes(turn));
}

export class WindowView {
  private readonly loader = new RunLoader();

  constructor(
    private readonly root: HTMLElement,
    private readonly mac: () => MacBridge,
  ) {}

  show(html: string, first: boolean): void {
    const next = document.createElement("div");
    next.innerHTML = html;
    const work = workOf(next);
    if (first) {
      const before = this.root.hasChildNodes() ? this.still(this.root) : undefined;
      this.loader.drop();
      this.root.replaceChildren(...next.childNodes);
      this.loader.place(this.root, work);
      homeGallery(this.root);
      if (before) before.animate([{ opacity: 1 }, { opacity: 0 }], { ...SCENE_FADE, fill: "forwards" }).finished.then(() => before.remove());
      else this.root.animate([{ opacity: 0 }, { opacity: 1 }], SCENE_FADE);
      this.mac().app();
      return;
    }
    const fadeRoute = routeChanged(routeOf(this.root), routeOf(next)) ? this.routeGhost() : undefined;
    const drifting: { el: Element; old: HTMLElement }[] = [];
    morphdom(this.root, next, {
      childrenOnly: true,
      onBeforeElUpdated: (from, to) => {
        if (this.loader.owns(from) || from.isEqualNode(to)) return false;
        if (from.classList.contains("board-live-row__label") && from.textContent?.trim() !== to.textContent?.trim())
          drifting.push({ el: from, old: from.cloneNode(true) as HTMLElement });
        return true;
      },
    });
    this.loader.place(this.root, work);
    homeGallery(this.root);
    this.anchorPeek();
    fadeRoute?.();
    this.mac().app();
    for (const { el, old } of drifting) this.drift(el, old);
  }

  private routeGhost(): (() => void) | undefined {
    const main = this.root.querySelector<HTMLElement>("#board-shell-content");
    if (!main) return undefined;
    const ghost = this.still(main);
    const box = main.getBoundingClientRect();
    Object.assign(ghost.style, {
      position: "fixed",
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      margin: "0",
      zIndex: "50",
      pointerEvents: "none",
    });
    return () => {
      ghost.animate([{ opacity: 1 }, { opacity: 0 }], { ...ROUTE_FADE, fill: "forwards" }).finished.then(() => ghost.remove());
      this.root.querySelector("#board-shell-content")?.animate([{ opacity: 0 }, { opacity: 1 }], ROUTE_FADE);
    };
  }

  private still(el: HTMLElement): HTMLElement {
    const copy = el.cloneNode(true) as HTMLElement;
    copy.removeAttribute("id");
    copy.classList.add("still");
    copy.setAttribute("aria-hidden", "true");
    document.body.append(copy);
    return copy;
  }

  private anchorPeek(): void {
    const peek = this.root.querySelector<HTMLElement>("[data-landing-anchor]");
    const link = peek?.dataset.landingAnchor ? this.root.querySelector(peek.dataset.landingAnchor) : null;
    if (!peek || !link) return;
    const box = link.getBoundingClientRect();
    Object.assign(peek.style, {
      position: "fixed",
      left: `${Math.min(box.left, innerWidth - peek.offsetWidth - 16)}px`,
      top: `${box.bottom + 8}px`,
    });
    peek.animate([{ opacity: 0, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
  }

  private drift(el: Element, old: HTMLElement): void {
    const box = el.getBoundingClientRect();
    old.style.cssText = `position:fixed;left:${box.left}px;top:${box.top}px;width:${box.width}px;pointer-events:none;margin:0`;
    document.body.append(old);
    old
      .animate([{ opacity: 1, transform: "translateY(0)", filter: "blur(0)" }, { opacity: 0, transform: "translateY(-6px)", filter: "blur(4px)" }], { ...DRIFT, fill: "forwards" })
      .finished.then(() => old.remove());
    el.animate([{ opacity: 0, transform: "translateY(6px)", filter: "blur(4px)" }, { opacity: 1, transform: "translateY(0)", filter: "blur(0)" }], DRIFT);
  }
}
