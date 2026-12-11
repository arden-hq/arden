import { traceChatScrollWrite } from "@/lib/dom/chatOpenPerformance";
import {
  observeScrollIntent,
  type ScrollIntent,
  SCROLL_INTENT_KIND,
  SCROLL_INTENT_DIRECTION
} from "@/lib/dom/scrollIntent";
import {
  anchorTopOf as anchorTopFor,
  captureAnchor,
  glideStep,
  landingAnchor,
  nextScrollMode,
  plannedScrollTop,
  scrollTailTop,
  type AnchorEdge,
  type ScrollAnchor,
  type ScrollEvent,
  type ScrollMode
} from "@/lib/dom/scrollPlan";
import type {
  FollowCommand,
  Gliding,
  Landing,
  ScrollEngine,
  ScrollInset,
  ScrollView,
  ScrollWindowPort
} from "@/lib/dom/scrollEngineTypes";

const NEAR_TAIL_PX = 70;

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
  let userScrollActive = false;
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
    let layoutChanged = false;
    for (const entry of entries) {
      const target = entry.target;
      const key = rowKeys.get(target);
      if (key !== undefined && target instanceof HTMLElement) {
        layoutChanged = true;
        const box = entry.borderBoxSize[0];
        port?.rowMeasured({
          key,
          element: target,
          heightPx: Math.max(0, box?.blockSize ?? target.getBoundingClientRect().height),
          widthPx: box?.inlineSize ?? target.clientWidth
        });
      } else if (target === inset?.element) {
        geometry = true;
      } else if (target === scroller) {
        geometry = true;
        layoutChanged = true;
      } else {
        layoutChanged = true;
      }
    }
    const insetChanged = geometry ? inset?.apply() !== false : false;
    if (layoutChanged || insetChanged) reconcile("resize", true);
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
    moved(element, flush, false);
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

  function moved(element: HTMLElement, flush: boolean, allowSettle = true): void {
    if (allowSettle) settleAtTail(element);
    followedAnchor =
      mode.kind === "following" && followMotion === "glide" && !reducedMotion()
        ? capture(element, "bottom")
        : undefined;
    const keep: string[] = [];
    if (landing && landing.command.key !== undefined) keep.push(landing.command.key);
    if (mode.kind === "reading" && mode.anchor.key !== undefined) keep.push(mode.anchor.key);
    if (glide && glide.held.key !== undefined) keep.push(glide.held.key);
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

  function capture(element: HTMLElement, at?: AnchorEdge): ScrollAnchor {
    return captureAnchor(element, content ?? element, at);
  }

  function anchorTopOf(element: HTMLElement, anchor: ScrollAnchor): number | undefined {
    return anchorTopFor(element, anchor, content ?? element, (key) => keyed(element, key));
  }

  function keyed(element: HTMLElement, key: string | undefined): HTMLElement | undefined {
    const root = content ?? element;
    if (key === undefined) return root;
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
    moved(element, true, false);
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
      (event.kind === SCROLL_INTENT_KIND.wheel ||
        event.kind === SCROLL_INTENT_KIND.touch ||
        event.kind === SCROLL_INTENT_KIND.key) &&
      event.direction !== SCROLL_INTENT_DIRECTION.end &&
      (event.direction === SCROLL_INTENT_DIRECTION.up
        ? element.scrollTop <= 0
        : scrollTailTop(element) - element.scrollTop <= 1)
    ) {
      gesture = false;
      interrupt();
      return;
    }
    switch (event.kind) {
      case SCROLL_INTENT_KIND.wheel:
        if (element.scrollHeight <= element.clientHeight) return;
        gesture = true;
        userScrollActive = true;
        if (
          event.direction === SCROLL_INTENT_DIRECTION.up ||
          landing !== undefined ||
          (glide !== undefined && mode.kind === "reading")
        )
          interrupt();
        return;
      case SCROLL_INTENT_KIND.key:
        if (event.direction === SCROLL_INTENT_DIRECTION.end) {
          follow({ motion: "instant" });
          return;
        }
        gesture = true;
        userScrollActive = true;
        interrupt();
        return;
      case SCROLL_INTENT_KIND.touch:
        gesture = true;
        userScrollActive = true;
        interrupt();
        return;
      case SCROLL_INTENT_KIND.pointer:
        pointer = true;
        gesture = true;
        userScrollActive = true;
        interrupt();
        return;
      case SCROLL_INTENT_KIND.selection:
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
        moved(node, true, false);
        return;
      }
      lastWrite = undefined;
      const allowSettle = userScrollActive || gesture;
      gesture = false;
      if (mode.kind === "reading")
        transition({
          kind: "user-scroll",
          anchor: capture(node)
        });
      moved(node, true, allowSettle);
    };
    const ended = () => {
      const allowSettle = userScrollActive || gesture;
      gesture = false;
      userScrollActive = false;
      moved(node, true, allowSettle);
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
        command.key === undefined ||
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
