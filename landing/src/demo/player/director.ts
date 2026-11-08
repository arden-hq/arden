import type { MacApp, MacBridge } from "../bridge";
import { type DemoData, type MacCue, type SceneName, type Step, prefersDark, shotUrl } from "../data";
import { waitForStep } from "./offers";
import { pointerClick, pointerTo } from "./pointer";
import { checkpoint, SPEED, Stopped, wait } from "./timing";
import type { WindowView } from "./view";

function readMs(root: ParentNode): number {
  const replies = root.querySelectorAll('[data-role="assistant"] .md');
  const words = (replies[replies.length - 1]?.textContent ?? "").split(/\s+/).filter(Boolean).length;
  return 1400 + words * 260;
}

const MAC_MS: Partial<Record<MacCue, number>> = { shoot: 520, quit: 420, relaunch: 1120, back: 460 };

function estimateMs(steps: readonly Step[]): number {
  const words = (html: string) => {
    const text = new DOMParser().parseFromString(html, "text/html").querySelectorAll('[data-role="assistant"] .md');
    return (text[text.length - 1]?.textContent ?? "").split(/\s+/).filter(Boolean).length;
  };
  const last = steps.findLastIndex((step) => step.kind === "frame");
  return steps.reduce((total, step, i) => {
    switch (step.kind) {
      case "frame":
        return total + (step.read || i === last ? Math.max(step.hold, 1400 + words(step.html) * 260) : step.hold) * SPEED;
      case "wait":
        return total + step.ms * SPEED;
      case "await":
        return total + 3000 + 870;
      case "press":
        return total + (step.tip === undefined ? 870 : 800 + (1300 + 220) * SPEED);
      case "note-open":
        return total + step.ms + 200;
      case "fold-sidebar":
        return total + 260;
      case "mac":
        return total + (MAC_MS[step.cue] ?? 0);
      case "note":
        return total;
    }
  }, 0);
}

const themed = (html: string) => html.replaceAll(shotUrl(false), shotUrl(prefersDark()));

const FOLD = { duration: 260, easing: "cubic-bezier(.32,.72,0,1)", fill: "forwards" } as const;

export class Director {
  private current: AbortController | undefined;

  constructor(
    private readonly data: DemoData,
    private readonly view: WindowView,
    private readonly root: HTMLElement,
    private readonly lights: HTMLElement,
  ) {}

  play(scene: SceneName): void {
    this.current?.abort();
    const run = new AbortController();
    this.current = run;
    this.mac().reset();
    this.front("Arden");
    this.mac().playing(scene, estimateMs(this.data.scenes[scene]));
    this.steps(this.data.scenes[scene], run.signal).then(
      () => this.mac().done(scene),
      (error: unknown) => {
        if (!(error instanceof Stopped)) throw error;
      },
    );
  }

  stop(scene: SceneName): void {
    this.current?.abort();
    this.current = undefined;
    const first = this.data.scenes[scene].find((step) => step.kind === "frame");
    if (this.root.hasChildNodes() || !first) return;
    this.mac().reset();
    this.view.show(themed(first.html), true);
  }

  private mac(): MacBridge {
    if (!window.mac) throw new Error("the Arden window has no Mac around it");
    return window.mac;
  }

  private front(app: MacApp): void {
    this.mac().front(app);
    this.lights.classList.toggle("inactive", app !== "Arden");
  }

  private async steps(steps: readonly Step[], signal: AbortSignal): Promise<void> {
    const last = steps.findLastIndex((step) => step.kind === "frame");
    let shown = false;
    for (const [i, step] of steps.entries()) {
      checkpoint(signal);
      await this.step(step, i === last, !shown, signal);
      if (step.kind === "frame") shown = true;
    }
  }

  private async step(step: Step, last: boolean, first: boolean, signal: AbortSignal): Promise<void> {
    const mac = this.mac();
    switch (step.kind) {
      case "frame":
        this.view.show(themed(step.html), first);
        return wait(step.read || last ? Math.max(step.hold, readMs(this.root)) : step.hold, signal);
      case "wait":
        return wait(step.ms, signal);
      case "await":
        return waitForStep(this.root, step.selector, signal);
      case "press":
        return step.tip === undefined ? pointerTo(this.root, step.selector, signal) : pointerClick(this.root, step.selector, step.tip, signal);
      case "fold-sidebar":
        await this.root.querySelector(".workspace-rail-dock")?.animate([{ transform: "translateX(0)" }, { transform: "translateX(-100%)" }], FOLD).finished;
        return;
      case "note":
        return mac.note(step.html === undefined ? undefined : themed(step.html));
      case "note-open":
        await mac.noteOpen(step.ms);
        return checkpoint(signal);
      case "mac":
        return this.cue(step.cue, signal);
    }
  }

  private async cue(cue: MacCue, signal: AbortSignal): Promise<void> {
    const mac = this.mac();
    switch (cue) {
      case "hold-wide":
        return mac.holdWide(true);
      case "release-wide":
        mac.holdWide(false);
        return mac.app();
      case "mail-in":
        mac.mail(true);
        return this.front("Mail");
      case "mail-out":
        mac.mail(false);
        return this.front("Arden");
      case "keys":
        return mac.keys();
      case "shoot":
        return mac.shoot();
      case "quit":
        await mac.toDock(true);
        mac.dockDot(false);
        return mac.wide();
      case "relaunch":
        mac.dockDot(true);
        await mac.bounce(2);
        return checkpoint(signal);
      case "back":
        return mac.toDock(false);
    }
  }
}
