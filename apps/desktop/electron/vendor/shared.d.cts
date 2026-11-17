export interface AppChord {
  key: string;
  shift: boolean;
}

export function appChord(
  input: {
    type: string;
    key: string;
    shift: boolean;
    alt: boolean;
    control: boolean;
    meta: boolean;
    isAutoRepeat?: boolean;
  },
  platform: NodeJS.Platform
): AppChord | undefined;

export const CURSOR_MOTION_SOURCE: string;

interface CursorPoint {
  x: number;
  y: number;
}

interface CursorPaint {
  point: CursorPoint;
  rotation: number;
  squash: number;
}

export interface CursorMotionModule {
  createCursorMotion(
    paint: (state: CursorPaint) => void,
    reduced: () => boolean
  ): {
    place(point: CursorPoint): void;
    moveTo(point: CursorPoint, frame: { width: number; height: number }): void;
    stop(): void;
  };
  cursorTransforms(state: CursorPaint): { node: string; glyph: string };
}

/** `src/lib/vault/keyRules.ts`: the rules of a saved key, shared with the renderer. */
export function keyName(value: unknown): string | undefined;
export function variableOf(name: string): string;
export function storedAddresses(value: unknown): string[] | undefined;
export function addressCovers(
  address: string,
  request: { readonly host: string; readonly port: number; readonly secure: boolean }
): boolean;
