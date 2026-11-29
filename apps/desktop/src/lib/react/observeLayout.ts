import { useEffect, useLayoutEffect, useRef, type DependencyList, type RefObject } from "react";
import { useLatest } from "@/lib/react/useLatest";

type Cleanup = (() => void) | undefined;

interface Applied {
  readonly key: DependencyList | undefined;
  readonly cleanup: Cleanup;
  readonly beforePaint: boolean;
}

function sameKey(previous: DependencyList | undefined, next: DependencyList | undefined): boolean {
  if (previous === undefined || next === undefined) return false;
  return (
    previous.length === next.length && previous.every((value, at) => Object.is(value, next[at]))
  );
}

export function useOnChange(
  readKey: () => DependencyList | undefined,
  run: () => Cleanup,
  beforePaint: boolean
): void {
  const applied = useRef<Applied | null>(null);
  const latest = useLatest(run);
  const apply = () => {
    const key = readKey();
    const current = applied.current;
    if (current !== null && sameKey(current.key, key)) return;
    applied.current = null;
    current?.cleanup?.();
    const cleanup = latest.current();
    applied.current = {
      key,
      cleanup: typeof cleanup === "function" ? cleanup : undefined,
      beforePaint
    };
  };
  useLayoutEffect(() => {
    if (beforePaint) apply();
  });
  useLayoutEffect(() => () => release(applied, true), []);
  useEffect(() => {
    if (!beforePaint) apply();
  });
  useEffect(() => () => release(applied, false), []);
}

function release(applied: RefObject<Applied | null>, beforePaint: boolean): void {
  const current = applied.current;
  if (current === null || current.beforePaint !== beforePaint) return;
  applied.current = null;
  current.cleanup?.();
}

export function useAfterLayout(run: () => Cleanup | void, deps?: DependencyList): void {
  useOnChange(
    () => deps,
    () => run() ?? undefined,
    true
  );
}

export type ElementTargets =
  | RefObject<Element | null>
  | (() => readonly (Element | null | undefined)[]);

export interface BindingOptions {
  readonly enabled?: boolean;
  readonly beforePaint?: boolean;
}

function resolveTargets(targets: ElementTargets): readonly Element[] {
  const found = typeof targets === "function" ? targets() : [targets.current];
  return found.filter((target): target is Element => target !== null && target !== undefined);
}

export function useElementBinding(
  targets: ElementTargets,
  bind: (elements: readonly Element[]) => Cleanup | void,
  deps: DependencyList | undefined,
  { enabled = true, beforePaint = false }: BindingOptions = {}
): void {
  useOnChange(
    () => [enabled, ...(deps ?? []), ...resolveTargets(targets)],
    () => (enabled ? (bind(resolveTargets(targets)) ?? undefined) : undefined),
    beforePaint
  );
}

export interface ObserverOptions extends BindingOptions {
  readonly immediate?: boolean;
}

interface Observing {
  observe(target: Element): void;
  disconnect(): void;
}

function useObserver<Entry>(
  create: (notify: (entries: readonly Entry[]) => void) => Observing | undefined,
  targets: ElementTargets,
  onChange: (entries: readonly Entry[]) => void,
  deps: DependencyList | undefined,
  { immediate = false, ...options }: ObserverOptions
): () => void {
  const latest = useLatest(onChange);
  const live = useRef<{ readonly observer: Observing | undefined } | undefined>(undefined);
  const observeAll = (observer: Observing | undefined, elements: readonly Element[]) => {
    if (immediate) latest.current([]);
    if (observer !== undefined) for (const element of elements) observer.observe(element);
  };
  useElementBinding(
    targets,
    (elements) => {
      if (elements.length === 0) return undefined;
      const observer = create((entries) => latest.current(entries));
      observeAll(observer, elements);
      live.current = { observer };
      return () => {
        live.current = undefined;
        observer?.disconnect();
      };
    },
    deps,
    options
  );
  return () => {
    const current = live.current;
    if (current === undefined) return;
    current.observer?.disconnect();
    observeAll(current.observer, resolveTargets(targets));
  };
}

export function useResizeObserver(
  targets: ElementTargets,
  onResize: (entries: readonly ResizeObserverEntry[]) => void,
  deps: DependencyList | undefined,
  options: ObserverOptions = {}
): () => void {
  return useObserver(
    (notify) => (typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(notify)),
    targets,
    onResize,
    deps,
    options
  );
}

export function useMutationObserver(
  targets: ElementTargets,
  onMutate: (records: readonly MutationRecord[]) => void,
  init: MutationObserverInit,
  deps: DependencyList | undefined,
  options: ObserverOptions = {}
): void {
  useObserver(
    (notify) => {
      const observer = new MutationObserver(notify);
      return {
        observe: (target) => observer.observe(target, init),
        disconnect: () => observer.disconnect()
      };
    },
    targets,
    onMutate,
    deps,
    options
  );
}

export function useIntersectionObserver(
  targets: ElementTargets,
  onIntersect: (entries: readonly IntersectionObserverEntry[]) => void,
  init: () => IntersectionObserverInit,
  deps: DependencyList | undefined,
  options: ObserverOptions = {}
): void {
  useObserver(
    (notify) =>
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver(notify, init()),
    targets,
    onIntersect,
    deps,
    options
  );
}
