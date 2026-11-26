import { type Glide, type ScrollAnchor } from "@/lib/dom/scrollPlan";

export interface ScrollView {
  readonly following: boolean;
  readonly nearTail: boolean;
}

export interface LandCommand {
  readonly key: string | undefined;
  readonly find?: ScrollAnchor["find"];
  readonly align: "start" | "center";
  readonly focus?: boolean | undefined;
  readonly motion: ScrollCommandMotion;
  readonly onSettled?: (() => void) | undefined;
  readonly onInterrupted?: (() => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
  readonly opening?: boolean | undefined;
}

export const SCROLL_COMMAND_MOTION = { instant: "instant", glide: "glide" } as const;
type ScrollCommandMotion = (typeof SCROLL_COMMAND_MOTION)[keyof typeof SCROLL_COMMAND_MOTION];

export interface FollowCommand {
  readonly motion: ScrollCommandMotion;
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

export interface Landing {
  readonly command: LandCommand;
  reached: LandingReached;
}

export const LANDING_REACHED = { none: "none", key: "key", target: "target" } as const;
type LandingReached = (typeof LANDING_REACHED)[keyof typeof LANDING_REACHED];

export interface Gliding {
  state: Glide;
  frame: number;
  lastTick: number;
  held: ScrollAnchor;
}
