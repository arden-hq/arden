import { traceChatScrollWrite } from "@/lib/dom/chatOpenPerformance";
import { observeScrollIntent, type ScrollIntent } from "@/lib/dom/scrollIntent";
import { scrollTailTop } from "@/lib/dom/scrollTail";
import {
  glideStep,
  landingEdgePx,
  nextScrollMode,
  plannedScrollTop,
  type Glide,
  type ScrollAnchor,
  type ScrollEvent,
  type ScrollMode
} from "@/lib/dom/scrollPlan";

const NEAR_TAIL_PX = 70;

export interface ScrollView {
  readonly following: boolean;
  readonly nearTail: boolean;
}

export interface LandCommand {
  readonly key: string;
  readonly find?: ScrollAnchor["find"];
  readonly align: "start" | "center";
  readonly focus?: boolean | undefined;
  readonly motion: "instant" | "glide";
  readonly onSettled?: (() => void) | undefined;
  readonly onInterrupted?: (() => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
  readonly opening?: boolean | undefined;
}

interface FollowCommand {
  readonly motion: "instant" | "glide";
}

export interface ScrollWindowPort {
  readonly reveal: (key: string) => boolean;
  readonly rowKey: (key: string) => string | undefined;
  readonly viewportMoved: (move: {
    readonly scroller: HTMLElement;
    readonly flush: boolean;
    readonly keep: readonly string[];
  }) => void;
  readonly rowMeasured: (row: {
    readonly key: string;
    readonly element: HTMLElement;
    readonly heightPx: number;
    readonly widthPx: number;
  }) => void;
}

export interface ScrollInset {
  readonly element: HTMLElement;
  readonly apply: () => void;
}

export interface ScrollEngine {
  readonly attachScroller: (node: HTMLElement | null) => void;
  readonly attachContent: (node: HTMLElement | null) => void;
  readonly attachInset: (inset: ScrollInset | undefined) => void;
  readonly observe: (key: string, node: HTMLElement | null) => void;
  readonly bindWindow: (port: ScrollWindowPort | undefined) => void;
  readonly follow: (command: FollowCommand) => void;
  readonly land: (command: LandCommand) => () => void;
  readonly hold: () => void;
  readonly reconcile: () => void;
  readonly subscribe: (listener: () => void) => () => void;
  readonly view: () => ScrollView;
}

interface Landing {
  readonly command: LandCommand;
  reached: "none" | "key" | "target";
}

interface Gliding {
  state: Glide;
  frame: number;
  lastTick: number;
  held: ScrollAnchor;
}

const bound = new WeakMap<HTMLElement, ScrollEngine>();

export function createScrollEngine({
  reducedMotion,
  trace = traceChatScrollWrite
}: {
  readonly reducedMotion: () => boolean;
  readonly trace?: typeof traceChatScrollWrite;
}): ScrollEngine {
  let scroller: HTMLElement | undefined;
  let content: HTMLElement | undefined;
  let inset: ScrollInset | undefined;
  let port: ScrollWindowPort | undefined;
  let mode: ScrollMode = { kind: "following" };
  let landing: Landing | undefined;
  let glide: Gliding | undefined;
  let followMotion: FollowCommand["motion"] = "instant";
  let followedAnchor: ScrollAnchor | undefined;
  let lastWrite: number | undefined;
  let gesture = false;
  let steered = false;
  let pointer = false;
  let view: ScrollView = { following: true, nearTail: true };
  let observer: ResizeObserver | undefined;
  let detach: (() => void) | undefined;
  const listeners = new Set<() => void>();
  const rows = new Map<string, HTMLElement>();
  const rowKeys = new WeakMap<Element, string>();

  const resizeObserver = (): ResizeObserver => (observer ??= new ResizeObserver(resized));

  function resized(entries: readonly ResizeObserverEntry[]): void {
    let geometry = false;
    for (const entry of entries) {
      const target = entry.target;
      const key = rowKeys.get(target);
      if (key !== undefined && target instanceof HTMLElement) {
        const box = entry.borderBoxSize[0];
        port?.rowMeasured({
          key,
          element: target,
          heightPx: Math.max(1, box?.blockSize ?? target.getBoundingClientRect().height),
          widthPx: box?.inlineSize ?? target.clientWidth
        });
      } else if (target === inset?.element || target === scroller) geometry = true;
    }
    if (geometry) inset?.apply();
    reconcile("resize", true);
  }

  function transition(event: ScrollEvent): void {
    mode = nextScrollMode(mode, event);
  }

  function reconcile(cause: string, flush = false): void {
    const element = scroller;
    if (!element || element.clientHeight === 0) return;
    const reached = resolveLanding(element);
    if (
      mode.kind === "following" &&
      glide === undefined &&
      followMotion === "glide" &&
      !reducedMotion()
    ) {
      const anchorTop = followedAnchor && anchorTopOf(element, followedAnchor);
      if (followedAnchor && anchorTop !== undefined) {
        const top = plannedScrollTop(
          { kind: "reading", anchor: followedAnchor },
          {
            scrollTop: element.scrollTop,
            scrollHeight: element.scrollHeight,
            clientHeight: element.clientHeight,
            anchorTop
          }
        );
        if (top !== undefined && Math.abs(top - element.scrollTop) >= 0.5)
          write(element, top, "anchor");
      }
      const gap = scrollTailTop(element) - element.scrollTop;
      if (gap > 0.5 && gap <= element.clientHeight / 2) startGlide(element);
    }
    const holding: ScrollMode =
      glide === undefined ? mode : { kind: "reading", anchor: glide.held };
    const anchorTop = holding.kind === "reading" ? anchorTopOf(element, holding.anchor) : undefined;
    if (holding.kind === "reading" && anchorTop === undefined) {
      const anchor = capture(element);
      if (glide === undefined) transition({ kind: "anchor-lost", anchor });
      else glide.held = anchor;
    } else {
      const top = plannedScrollTop(holding, {
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
        anchorTop
      });
      if (top !== undefined && Math.abs(top - element.scrollTop) >= 0.5) write(element, top, cause);
    }
    if (reached) settle();
    moved(element, flush);
  }

  function resolveLanding(element: HTMLElement): boolean {
    const job = landing;
    if (!job || job.reached === "target") return false;
    const command = job.command;
    const row = keyed(element, command.key);
    if (!row) return false;
    const target = command.find?.(content ?? element);
    if (command.find !== undefined && target === undefined) {
      if (job.reached === "none") {
        job.reached = "key";
        transition({ kind: "land", anchor: landingAnchor(element, command, row, undefined) });
      }
      return false;
    }
    job.reached = "target";
    transition({
      kind: "land",
      anchor: landingAnchor(element, command, target ?? row, command.find)
    });
    if (command.motion === "glide" && !reducedMotion()) {
      startGlide(element);
      return false;
    }
    return true;
  }

  function landingAnchor(
    element: HTMLElement,
    command: LandCommand,
    box: Element | Range,
    find: LandCommand["find"]
  ): ScrollAnchor {
    const style = getComputedStyle(element);
    return {
      key: command.key,
      innerId: undefined,
      find,
      edgePx: landingEdgePx({
        align: command.align,
        clientHeight: element.clientHeight,
        clearancePx: Number.parseFloat(style.scrollPaddingTop) || 0,
        bottomInsetPx: Number.parseFloat(style.getPropertyValue("--chat-bottom-h")) || 0,
        targetHeightPx: box.getBoundingClientRect().height
      })
    };
  }

  function settle(): void {
    const job = landing;
    landing = undefined;
    if (!job) return;
    if (job.command.focus) {
      const target = scroller && job.command.find?.(content ?? scroller);
      if (target instanceof HTMLElement) {
        if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    }
    job.command.onSettled?.();
  }

  function write(element: HTMLElement, top: number, cause: string): void {
    trace({ owner: `engine:${cause}`, element, top });
    element.scrollTop = top;
    lastWrite = element.scrollTop;
  }

  function settleAtTail(element: HTMLElement): void {
    if (
      mode.kind !== "reading" ||
      gesture ||
      pointer ||
      landing !== undefined ||
      glide !== undefined ||
      scrollTailTop(element) - element.scrollTop > 1
    )
      return;
    transition({ kind: "tail-reached" });
    followedAnchor = capture(element, "bottom");
  }

  function moved(element: HTMLElement, flush: boolean): void {
    settleAtTail(element);
    followedAnchor = mode.kind === "following" ? capture(element, "bottom") : undefined;
    const keep: string[] = [];
    if (landing && landing.command.key !== "") keep.push(landing.command.key);
    if (mode.kind === "reading" && mode.anchor.key !== "") keep.push(mode.anchor.key);
    if (glide && glide.held.key !== "") keep.push(glide.held.key);
    port?.viewportMoved({ scroller: element, flush, keep });
    publish(element);
  }

  function publish(element: HTMLElement): void {
    const following = mode.kind === "following";
    const nearTail = scrollTailTop(element) - element.scrollTop <= NEAR_TAIL_PX;
    if (view.following === following && view.nearTail === nearTail) return;
    view = { following, nearTail };
    for (const listener of listeners) listener();
  }

  function capture(element: HTMLElement, at: "top" | "bottom" = "top"): ScrollAnchor {
    const root = content ?? element;
    const viewport = element.getBoundingClientRect();
    const edge = viewport.top;
    let anchor: HTMLElement | undefined;
    const candidates = [...root.querySelectorAll<HTMLElement>("[data-scroll-key]")];
    if (at === "bottom") candidates.reverse();
    for (const candidate of candidates) {
      anchor = candidate;
      const box = anchorSurface(element, candidate).getBoundingClientRect();
      if (at === "bottom" ? box.top < viewport.bottom : box.bottom > edge) break;
    }
    if (!anchor)
      return {
        key: "",
        innerId: undefined,
        edgePx: root.getBoundingClientRect().top - edge,
        find: undefined
      };
    let inner: HTMLElement | undefined;
    const messages = [...anchor.querySelectorAll<HTMLElement>("[data-id]")];
    if (at === "bottom") messages.reverse();
    for (const candidate of messages) {
      const box = anchorSurface(element, candidate).getBoundingClientRect();
      if (at === "bottom" ? box.top < viewport.bottom : box.bottom > edge) {
        inner = candidate;
        break;
      }
    }
    return {
      key: anchor.dataset.scrollKey ?? "",
      innerId: inner?.dataset.id,
      edgePx: anchorSurface(element, inner ?? anchor).getBoundingClientRect()[at] - edge,
      ...(at === "bottom" ? { edge: "bottom" as const } : {}),
      find: undefined
    };
  }

  function anchorTopOf(element: HTMLElement, anchor: ScrollAnchor): number | undefined {
    const box = anchorBox(element, anchor);
    if (!box) return undefined;
    return (
      box.getBoundingClientRect()[anchor.edge ?? "top"] -
      element.getBoundingClientRect().top +
      element.scrollTop
    );
  }

  function anchorBox(element: HTMLElement, anchor: ScrollAnchor): Element | Range | undefined {
    if (anchor.find !== undefined) return anchor.find(content ?? element);
    const inner =
      anchor.innerId === undefined
        ? undefined
        : (content ?? element).querySelector(`[data-id="${CSS.escape(anchor.innerId)}"]`);
    const target = inner ?? keyed(element, anchor.key);
    return target ? anchorSurface(element, target) : undefined;
  }

  function anchorSurface(root: HTMLElement, target: Element): Element {
    let surface = target;
    for (let node = target.parentElement; node && node !== root; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === "auto" || overflow === "scroll") surface = node;
    }
    return surface;
  }

  function keyed(element: HTMLElement, key: string): HTMLElement | undefined {
    const root = content ?? element;
    if (key === "") return root;
    const row = port?.rowKey(key) ?? key;
    return (
      rows.get(row) ??
      root.querySelector<HTMLElement>(`[data-scroll-key="${CSS.escape(row)}"]`) ??
      undefined
    );
  }

  function startGlide(element: HTMLElement): void {
    stopGlide();
    const anchor = mode.kind === "following" ? followedAnchor : undefined;
    const position = anchor && anchorTopOf(element, anchor);
    glide = {
      state: { velocity: 0 },
      lastTick: 0,
      frame: requestAnimationFrame(tick),
      held:
        anchor && position !== undefined
          ? { ...anchor, edgePx: position - element.scrollTop }
          : capture(element, mode.kind === "following" ? "bottom" : "top")
    };
  }

  function stopGlide(): void {
    if (glide) cancelAnimationFrame(glide.frame);
    glide = undefined;
  }

  function tick(now: number): void {
    const element = scroller;
    const current = glide;
    if (!element || !current) return;
    const elapsedFrames =
      current.lastTick === 0 ? 1 : Math.min(3, (now - current.lastTick) / (1000 / 60));
    current.lastTick = now;
    const target = plannedScrollTop(mode, {
      scrollTop: element.scrollTop,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      anchorTop: mode.kind === "reading" ? anchorTopOf(element, mode.anchor) : undefined
    });
    const gap = target === undefined ? 0 : target - element.scrollTop;
    const following = mode.kind === "following";
    const reach = following ? element.clientHeight / 2 : element.clientHeight;
    let arrived = target === undefined;
    if (target !== undefined && following && (gap < 0 || gap > reach)) {
      write(element, target, "follow");
      arrived = true;
    } else if (target !== undefined && Math.abs(gap) > reach) {
      write(element, target - Math.sign(gap) * reach, "glide");
    } else if (target !== undefined) {
      const step = glideStep({ gap, glide: current.state, elapsedFrames });
      write(element, element.scrollTop + step.delta, "glide");
      if (step.glide) current.state = step.glide;
      else arrived = true;
    }
    if (arrived) {
      glide = undefined;
      settle();
    } else {
      const position = anchorTopOf(element, current.held);
      current.held =
        position === undefined
          ? capture(element, mode.kind === "following" ? "bottom" : "top")
          : { ...current.held, edgePx: position - element.scrollTop };
      current.frame = requestAnimationFrame(tick);
    }
    moved(element, true);
  }

  function interrupt(): void {
    const element = scroller;
    if (!element) return;
    const job = landing;
    landing = undefined;
    steered = true;
    stopGlide();
    transition({ kind: "user-intent", anchor: capture(element) });
    settleAtTail(element);
    publish(element);
    job?.command.onInterrupted?.();
  }

  function intent(element: HTMLElement, event: ScrollIntent): void {
    if (
      (event.kind === "wheel" || event.kind === "touch" || event.kind === "key") &&
      event.direction !== "end" &&
      (event.direction === "up"
        ? element.scrollTop <= 0
        : scrollTailTop(element) - element.scrollTop <= 1)
    ) {
      gesture = false;
      interrupt();
      return;
    }
    switch (event.kind) {
      case "wheel":
        if (element.scrollHeight <= element.clientHeight) return;
        gesture = true;
        if (
          event.direction === "up" ||
          landing !== undefined ||
          (glide !== undefined && mode.kind === "reading")
        )
          interrupt();
        return;
      case "key":
        if (event.direction === "end") {
          follow({ motion: "instant" });
          return;
        }
        gesture = true;
        interrupt();
        return;
      case "touch":
        gesture = true;
        interrupt();
        return;
      case "pointer":
        pointer = true;
        gesture = true;
        interrupt();
        return;
      case "selection":
        interrupt();
        return;
    }
  }

  function follow(command: FollowCommand): void {
    landing = undefined;
    steered = true;
    stopGlide();
    transition({ kind: "follow" });
    followMotion = command.motion;
    const element = scroller;
    if (element && command.motion === "glide" && !reducedMotion()) {
      const gap = scrollTailTop(element) - element.scrollTop;
      if (gap >= 0 && gap <= element.clientHeight / 2) {
        startGlide(element);
        publish(element);
        return;
      }
    }
    reconcile("follow");
  }

  function attachScroller(node: HTMLElement | null): void {
    if (node === (scroller ?? null)) return;
    detach?.();
    detach = undefined;
    if (!node) return;
    const owner = bound.get(node);
    if (owner !== undefined && owner !== engine)
      throw new Error("This scroller is already bound to another scroll engine.");
    bound.set(node, engine);
    scroller = node;
    const resize = resizeObserver();
    resize.observe(node);
    const stopIntent = observeScrollIntent({
      element: node,
      onIntent: (event) => intent(node, event)
    });
    const scrolled = () => {
      const top = node.scrollTop;
      if (lastWrite !== undefined && Math.abs(top - lastWrite) < 0.5) {
        moved(node, true);
        return;
      }
      lastWrite = undefined;
      gesture = false;
      if (mode.kind === "reading")
        transition({
          kind: "user-scroll",
          anchor: capture(node)
        });
      moved(node, true);
    };
    const ended = () => {
      gesture = false;
      moved(node, true);
    };
    const pointerMove = () => {
      if (pointer) gesture = true;
    };
    const pointerUp = () => {
      if (!pointer) return;
      pointer = false;
      ended();
    };
    const pointerCancel = pointerUp;
    node.addEventListener("scroll", scrolled, { passive: true });
    node.addEventListener("scrollend", ended);
    window.addEventListener("pointermove", pointerMove, { passive: true });
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerCancel);
    detach = () => {
      node.removeEventListener("scroll", scrolled);
      node.removeEventListener("scrollend", ended);
      window.removeEventListener("pointermove", pointerMove);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerCancel);
      stopIntent();
      resize.unobserve(node);
      stopGlide();
      landing = undefined;
      lastWrite = undefined;
      bound.delete(node);
      scroller = undefined;
    };
    reconcile("attach");
  }

  const engine: ScrollEngine = {
    attachScroller,
    attachContent: (node) => {
      if (node === (content ?? null)) return;
      if (content) resizeObserver().unobserve(content);
      content = node ?? undefined;
      if (node) resizeObserver().observe(node);
    },
    attachInset: (next) => {
      if (next === inset) return;
      if (inset) resizeObserver().unobserve(inset.element);
      inset = next;
      if (next) resizeObserver().observe(next.element);
    },
    observe: (key, node) => {
      const previous = rows.get(key);
      if (previous === node) return;
      if (previous) {
        resizeObserver().unobserve(previous);
        rowKeys.delete(previous);
        rows.delete(key);
      }
      if (!node) return;
      rows.set(key, node);
      rowKeys.set(node, key);
      resizeObserver().observe(node);
    },
    bindWindow: (next) => {
      port = next;
    },
    follow,
    land: (command) => {
      if (command.opening && steered) {
        command.onInterrupted?.();
        return () => {};
      }
      steered = true;
      landing = undefined;
      stopGlide();
      const element = scroller;
      const known =
        command.key === "" ||
        port?.reveal(command.key) === true ||
        (element !== undefined && keyed(element, command.key) !== undefined);
      if (!element || !known) {
        (command.onUnavailable ?? command.onInterrupted)?.();
        return () => {};
      }
      const job: Landing = { command, reached: "none" };
      landing = job;
      reconcile("land");
      return () => {
        if (landing !== job) return;
        landing = undefined;
        stopGlide();
      };
    },
    hold: interrupt,
    reconcile: () => reconcile("commit"),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    view: () => view
  };
  return engine;
}
