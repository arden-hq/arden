import { useEffect, useLayoutEffect, type RefObject } from "react";
import { useLatest } from "@/lib/react/useLatest";

type EventMapOf<Target> = Target extends Window
  ? WindowEventMap
  : Target extends Document
    ? DocumentEventMap
    : Target extends MediaQueryList
      ? MediaQueryListEventMap
      : Target extends HTMLElement
        ? HTMLElementEventMap
        : object;

type EventFor<Target, Type extends string> = Type extends keyof EventMapOf<Target>
  ? EventMapOf<Target>[Type]
  : Event;

type ListenerTarget = EventTarget | null | undefined;

export interface EventListenerOptions {
  readonly capture?: boolean;
  readonly passive?: boolean;
  readonly enabled?: boolean;
  readonly beforePaint?: boolean;
}

function resolveTarget(source: ListenerTarget | RefObject<ListenerTarget>): ListenerTarget {
  if (source === null || source === undefined) return source;
  return "addEventListener" in source ? source : source.current;
}

function bind(
  source: ListenerTarget | RefObject<ListenerTarget>,
  type: string,
  handler: RefObject<(event: never) => void>,
  capture: boolean,
  passive: boolean | undefined
): (() => void) | undefined {
  const element = resolveTarget(source);
  if (!element) return undefined;
  const listener = (event: Event) => handler.current(event as never);
  element.addEventListener(
    type,
    listener,
    passive === undefined ? { capture } : { capture, passive }
  );
  return () => element.removeEventListener(type, listener, { capture });
}

export function useEventListener<Target extends EventTarget, Type extends string>(
  target: Target | null | undefined | RefObject<Target | null>,
  type: Type,
  handler: (event: EventFor<Target, Type>) => void,
  options: EventListenerOptions = {}
): void {
  const { capture = false, passive, enabled = true, beforePaint = false } = options;
  const latest = useLatest(handler);
  useEffect(() => {
    if (!enabled || beforePaint) return undefined;
    return bind(target, type, latest, capture, passive);
  }, [target, type, capture, passive, enabled, beforePaint, latest]);
  useLayoutEffect(() => {
    if (!enabled || !beforePaint) return undefined;
    return bind(target, type, latest, capture, passive);
  }, [target, type, capture, passive, enabled, beforePaint, latest]);
}
