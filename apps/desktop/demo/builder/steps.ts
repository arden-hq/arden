
export type MacCue =
  | "hold-wide"
  | "release-wide"
  | "mail-in"
  | "mail-out"
  | "keys"
  | "shoot"
  | "quit"
  | "relaunch"
  | "back";

export type Step =
  | { readonly kind: "frame"; readonly html: string; readonly hold: number; readonly read?: true }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "await"; readonly selector: string }
  | { readonly kind: "press"; readonly selector: string; readonly tip?: string }
  | { readonly kind: "fold-sidebar" }
  | { readonly kind: "mac"; readonly cue: MacCue }
  | { readonly kind: "note"; readonly html: string | null }
  | { readonly kind: "note-open"; readonly ms: number };

export interface CapturedScene {
  readonly scene: string;
  readonly steps: readonly Step[];
}
