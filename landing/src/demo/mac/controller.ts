import type { MacApp, MacBridge } from "../bridge";
import { type SceneName, prefersDark, shotUrl } from "../data";

export const SCREEN = { width: 1440, height: 900 } as const;
const WINDOW = { x: 125, y: 44, width: 1190, height: 744 } as const;
const MAIL = { x: 520, y: 150, width: 780, height: 480 } as const;
const NOTE = { top: 36, right: 18, width: 340 } as const;

const CAMERA_MS = 1000;

export interface MacParts {
  readonly screen: HTMLElement;
  readonly window: HTMLElement;
  readonly overlays: HTMLElement;
  readonly ardenTile: HTMLElement;
}

export interface MacEvents {
  front(app: MacApp): void;
  dockDot(on: boolean): void;
  playing(scene: SceneName, ms: number): void;
  done(scene: SceneName): void;
}

interface Camera {
  readonly s: number;
  readonly x: number;
  readonly y: number;
}

export class MacController implements MacBridge {
  private camera: Camera = { s: 1, x: 0, y: 0 };
  private wideHeld = false;
  private mailEl: HTMLImageElement | undefined;
  private noteEl: HTMLElement | undefined;

  constructor(
    private readonly parts: MacParts,
    private readonly events: MacEvents,
  ) {}

  app(instant = false): void {
    if (this.wideHeld || this.noteEl || this.mailEl) return this.wide();
    const s = Math.min((SCREEN.width * 0.97) / WINDOW.width, (SCREEN.height * 0.97) / WINDOW.height);
    const x = SCREEN.width / 2 - s * (WINDOW.x + WINDOW.width / 2);
    const y = SCREEN.height / 2 - s * (WINDOW.y + WINDOW.height / 2);
    this.move({ s, x, y }, instant);
  }

  wide(): void {
    this.move({ s: 1, x: 0, y: 0 });
  }

  holdWide(on: boolean): void {
    this.wideHeld = on;
    if (on) this.wide();
  }

  front(app: MacApp): void {
    this.events.front(app);
    if (this.mailEl) this.mailEl.style.zIndex = app === "Mail" ? "5" : "1";
  }

  dockDot(on: boolean): void {
    this.events.dockDot(on);
  }

  keys(): void {
    const keys = document.createElement("div");
    keys.className = "mac-keys";
    keys.innerHTML = "<kbd>⇧</kbd><kbd>⌘</kbd><kbd>⌘</kbd>";
    this.parts.overlays.append(keys);
    keys.animate([{ opacity: 0, transform: "translateY(8px) scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
    setTimeout(() => keys.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 260, fill: "forwards" }).finished.then(() => keys.remove()), 1200);
  }

  mail(on: boolean): void {
    this.wide();
    const mail = this.mailEl;
    if (on && !mail) {
      const next = document.createElement("img");
      next.className = "mac-mail";
      next.src = shotUrl(prefersDark());
      next.alt = "";
      next.width = MAIL.width;
      next.height = MAIL.height;
      this.parts.overlays.append(next);
      next.animate([{ opacity: 0, transform: "scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 260, easing: "ease-out" });
      this.mailEl = next;
    }
    if (!on && mail) {
      this.mailEl = undefined;
      mail.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(10px) scale(.97)" }], { duration: 340, easing: "ease-in", fill: "forwards" }).finished.then(() => mail.remove());
    }
  }

  async shoot(): Promise<void> {
    const mail = this.mailEl;
    if (!mail) return;
    const at = { left: `${MAIL.x}px`, top: `${MAIL.y}px`, width: `${MAIL.width}px`, height: `${MAIL.height}px` };
    const flash = document.createElement("div");
    flash.className = "mac-flash";
    Object.assign(flash.style, at);
    this.parts.overlays.append(flash);
    flash.animate([{ opacity: 0.85 }, { opacity: 0 }], { duration: 380, easing: "ease-out", fill: "forwards" }).finished.then(() => flash.remove());
    const shot = document.createElement("img");
    shot.className = "mac-flyshot";
    shot.src = mail.src;
    shot.alt = "";
    Object.assign(shot.style, at);
    this.parts.overlays.append(shot);
    const dx = SCREEN.width - NOTE.right - NOTE.width - MAIL.x;
    const dy = NOTE.top + 4 - MAIL.y;
    await shot.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(${52 / MAIL.width})`, opacity: 0.2 }], { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)", fill: "forwards" }).finished;
    shot.remove();
  }

  note(html: string | undefined): void {
    const previous = this.noteEl;
    if (html === undefined) {
      this.noteEl = undefined;
      previous?.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(-6px)" }], { duration: 220, fill: "forwards" }).finished.then(() => previous.remove());
      return;
    }
    const template = document.createElement("template");
    template.innerHTML = html;
    const next = template.content.firstElementChild;
    if (!(next instanceof HTMLElement)) return;
    next.classList.add("mac-note");
    const card = () => next.querySelector(".hand-note__card");
    if (!previous) {
      this.parts.overlays.append(next);
      card()?.animate([{ opacity: 0, transform: "translateY(-6px) scale(.98)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" });
    } else {
      const before = previous.querySelector(".hand-note__card")?.getBoundingClientRect().height;
      previous.replaceWith(next);
      const after = card()?.getBoundingClientRect().height;
      const k = this.pixelScale();
      if (before && after) card()?.animate([{ height: `${before / k}px` }, { height: `${after / k}px` }], { duration: 240, easing: "cubic-bezier(.22,1,.36,1)" });
      next
        .querySelectorAll(".hand-note__body, .hand-note__head, .hand-note__actions, .hand-note__field")
        .forEach((part) => part.animate([{ opacity: 0, filter: "blur(3px)" }, { opacity: 1, filter: "blur(0)" }], { duration: 240, easing: "cubic-bezier(0,0,.58,1)" }));
    }
    this.noteEl = next;
  }

  noteOpen(ms: number): Promise<void> {
    const open = this.noteEl?.querySelector(".hand-note__actions button");
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        open?.animate([{ transform: "scale(1)" }, { transform: "scale(.94)" }, { transform: "scale(1)" }], { duration: 180 });
        setTimeout(done, 200);
      }, ms);
      open?.addEventListener("click", done, { once: true });
    });
  }

  toDock(out: boolean): Promise<void> {
    this.wide();
    this.events.front(out ? "Finder" : "Arden");
    const tile = this.local(this.parts.ardenTile.getBoundingClientRect());
    const dx = tile.x - (WINDOW.x + WINDOW.width / 2);
    const dy = tile.y - (WINDOW.y + WINDOW.height / 2);
    const closed = { transform: `translate(${dx}px, ${dy}px) scale(.04)`, opacity: 0 };
    const open = { transform: "none", opacity: 1 };
    return this.parts.window
      .animate(out ? [open, closed] : [closed, open], { duration: out ? 420 : 460, easing: out ? "cubic-bezier(.5,0,.75,0)" : "cubic-bezier(.2,.9,.3,1)", fill: "forwards" })
      .finished.then(() => undefined);
  }

  async bounce(times: number): Promise<void> {
    for (let i = 0; i < times; i++)
      await this.parts.ardenTile.animate(
        [
          { transform: "translateY(0)" },
          { transform: "translateY(-22px)", easing: "cubic-bezier(.2,.8,.4,1)" },
          { transform: "translateY(0)", easing: "cubic-bezier(.6,0,.8,.4)" },
        ],
        { duration: 560 },
      ).finished;
  }

  reset(): void {
    this.wideHeld = false;
    for (const el of [this.noteEl, this.mailEl]) el?.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 320, fill: "forwards" }).finished.then(() => el.remove());
    this.noteEl = undefined;
    this.mailEl = undefined;
    const moving = this.parts.window.getAnimations();
    moving.forEach((animation) => animation.cancel());
    if (moving.length > 0) this.parts.window.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: "cubic-bezier(.2,.9,.3,1)" });
    this.events.front("Arden");
    this.events.dockDot(true);
  }

  playing(scene: SceneName, ms: number): void {
    this.events.playing(scene, ms);
  }

  done(scene: SceneName): void {
    this.events.done(scene);
  }

  private move(to: Camera, instant = false): void {
    const screen = this.parts.screen;
    const transform = `translate(${to.x}px, ${to.y}px) scale(${to.s})`;
    if (instant) {
      screen.getAnimations().forEach((animation) => animation.cancel());
      screen.style.transform = transform;
      this.camera = to;
      return;
    }
    if (Math.abs(to.s - this.camera.s) < 0.02 && Math.abs(to.x - this.camera.x) < 30 && Math.abs(to.y - this.camera.y) < 30) return;
    const from = getComputedStyle(screen).transform;
    screen.getAnimations().forEach((animation) => animation.cancel());
    screen.style.transform = transform;
    screen.animate([{ transform: from === "none" ? "none" : from }, { transform }], { duration: CAMERA_MS, easing: "cubic-bezier(.4,0,.2,1)" });
    this.camera = to;
  }

  private pixelScale(): number {
    return this.parts.screen.getBoundingClientRect().width / SCREEN.width || 1;
  }

  private local(box: DOMRect): { x: number; y: number } {
    const screen = this.parts.screen.getBoundingClientRect();
    const k = this.pixelScale();
    return { x: (box.left + box.width / 2 - screen.left) / k, y: (box.top + box.height / 2 - screen.top) / k };
  }
}
