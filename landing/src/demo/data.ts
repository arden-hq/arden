
export const SCENES = ["space", "hand", "restart", "home", "refs", "thread", "auto", "agents"] as const;
export type SceneName = (typeof SCENES)[number];

export type MacCue = "hold-wide" | "release-wide" | "mail-in" | "mail-out" | "keys" | "shoot" | "quit" | "relaunch" | "back";

export type Step =
  | { readonly kind: "frame"; readonly html: string; readonly hold: number; readonly read: boolean }
  | { readonly kind: "wait"; readonly ms: number }
  /** The visitor presses (or hovers) this; the pointer does after a while. */
  | { readonly kind: "await"; readonly selector: string }
  /** The pointer presses this now, its tooltip first when given. */
  | { readonly kind: "press"; readonly selector: string; readonly tip: string | undefined }
  | { readonly kind: "fold-sidebar" }
  | { readonly kind: "mac"; readonly cue: MacCue }
  /** The Hand it to Arden note in a state, or gone. */
  | { readonly kind: "note"; readonly html: string | undefined }
  | { readonly kind: "note-open"; readonly ms: number };

export interface DemoData {
  readonly attrs: Readonly<Record<string, string>>;
  readonly scenes: Readonly<Record<SceneName, readonly Step[]>>;
}

type Patch = readonly (readonly [copy: number, skip: number, insert: string])[];
type WireStep =
  | { readonly kind: "frame"; readonly html: string; readonly hold: number; readonly read?: true }
  | { readonly kind: "frame"; readonly patch: Patch; readonly hold: number; readonly read?: true }
  | { readonly kind: "press"; readonly selector: string; readonly tip?: string }
  | { readonly kind: "note"; readonly html: string | null }
  | Exclude<Step, { kind: "frame" | "press" | "note" }>;
interface WireData {
  readonly attrs: Readonly<Record<string, string>>;
  readonly scenes: Readonly<Record<SceneName, readonly WireStep[]>>;
}

export const DEMO_BASE = "/demo";
export const tokens = (html: string) => html.split(/(?<=>)/);

function applyPatch(previous: readonly string[], patch: Patch): string {
  const out: string[] = [];
  let at = 0;
  for (const [copy, skip, insert] of patch) {
    out.push(...previous.slice(at, at + copy), insert);
    at += copy + skip;
  }
  out.push(...previous.slice(at));
  return out.join("");
}

function unpack(steps: readonly WireStep[]): Step[] {
  let previous: string[] = [];
  return steps.map((step): Step => {
    switch (step.kind) {
      case "frame": {
        const html = "html" in step ? step.html : applyPatch(previous, step.patch);
        previous = tokens(html);
        return { kind: "frame", html, hold: step.hold, read: step.read === true };
      }
      case "press":
        return { kind: "press", selector: step.selector, tip: step.tip };
      case "note":
        return { kind: "note", html: step.html ?? undefined };
      default:
        return step;
    }
  });
}

let loading: Promise<DemoData> | undefined;

export function loadDemo(): Promise<DemoData> {
  loading ??= fetch(`${DEMO_BASE}/frames.json`).then(async (response) => {
    if (!response.ok) throw new Error(`demo frames: ${response.status}`);
    const wire = (await response.json()) as WireData;
    const scenes = Object.fromEntries(Object.entries(wire.scenes).map(([name, steps]) => [name, unpack(steps)])) as Record<SceneName, Step[]>;
    return { attrs: wire.attrs, scenes };
  });
  return loading;
}

export const shotUrl = (dark: boolean) => `${DEMO_BASE}/shots/invoice${dark ? "-dark" : ""}.png`;

export const prefersDark = () => matchMedia("(prefers-color-scheme: dark)").matches;
