import "@/components/domain/space-mark/space-mark.css";
import { useRef } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { useMirror } from "@/lib/react/useMirror";
import type { SpaceMarkLook } from "@arden-hq/protocol/spaces";
import { withCssVars } from "@/lib/dom/cssVars";
import {
  registerMark,
  setMarkLook,
  setMarkState,
  type MarkEntry,
  type SpaceMarkState
} from "./causticRenderer";
import { DEFAULT_LOOK } from "./spaceLook";
import { useSpaceLook } from "./spaceStates";

export const SPACE_ROW_MARK_SIZE = 32;
/** The mark inside a compact control: the collapsed sidebar card. */
export const SPACE_CARD_MARK_SIZE = 24;

export function SpaceMark({
  spaceKey,
  state,
  size,
  look,
  contrast = false
}: {
  readonly spaceKey: string;
  readonly state: SpaceMarkState;
  readonly size: number;
  readonly look?: SpaceMarkLook | undefined;
  readonly contrast?: boolean;
}): React.JSX.Element {
  const saved = useSpaceLook(spaceKey);
  const shown = look ?? saved;
  const canvas = useRef<HTMLCanvasElement>(null);
  const entry = useRef<MarkEntry | null>(null);
  useSubscription(() => {
    const element = canvas.current;
    if (!element) return undefined;
    const made: MarkEntry = {
      canvas: element,
      key: spaceKey,
      state: "idle",
      look: DEFAULT_LOOK,
      contrast,
      surface: element.closest('[data-surface="inverse"]') ? "inverse" : "page"
    };
    entry.current = made;
    return registerMark(made);
  }, [spaceKey, contrast]);
  useMirror(
    state,
    (next) => {
      if (entry.current) setMarkState(entry.current, next);
    },
    { restartOn: [spaceKey] }
  );
  useMirror(
    shown,
    (next) => {
      if (entry.current) setMarkLook(entry.current, next);
    },
    { restartOn: [spaceKey] }
  );
  return (
    <span
      aria-hidden
      className="space-mark"
      data-space-key={spaceKey}
      data-state={state}
      style={withCssVars({ "--space-mark-size": `${size}px` })}
    >
      <canvas ref={canvas} className="space-mark__pool" />
    </span>
  );
}
