import { useCallback, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { createScrollEngine } from "@/lib/dom/scrollEngine";
import { type ScrollEngine, type ScrollView } from "@/lib/dom/scrollEngineTypes";
import { reduceMotion } from "@/lib/motion/reduceMotion";

export function useScrollEngine(): {
  readonly engine: ScrollEngine;
  readonly view: ScrollView;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly attachScroller: (node: HTMLElement | null) => void;
} {
  const [engine] = useState(() => createScrollEngine({ reducedMotion: reduceMotion }));
  const scrollRef = useRef<HTMLElement | null>(null);
  const attachScroller = useCallback(
    (node: HTMLElement | null) => {
      scrollRef.current = node;
      engine.attachScroller(node);
    },
    [engine]
  );
  const view = useSyncExternalStore(engine.subscribe, engine.view);
  return { engine, view, scrollRef, attachScroller };
}
