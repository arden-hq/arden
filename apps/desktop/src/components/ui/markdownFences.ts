import { createContext, type ReactNode } from "react";

type FenceDraw = (raw: string, closed: boolean) => ReactNode;

export const FenceTail = createContext<string | undefined>(undefined);

type FenceStreaming = "code" | "placeholder" | "block" | "render";

export type FenceRenderer =
  | {
      streaming: Exclude<FenceStreaming, "placeholder">;
      render: FenceDraw;
    }
  | { streaming: "placeholder"; render: FenceDraw; placeholder: FenceDraw };

let fences: ReadonlyMap<string, FenceRenderer> = new Map();

export function configureMarkdownFences(registry: Readonly<Record<string, FenceRenderer>>): void {
  fences = new Map(Object.entries(registry));
}

export function settledFence(language: string, raw: string): ReactNode {
  const fence = fences.get(language);
  if (fence === undefined || !raw.trim()) return null;
  return fence.render(raw, true);
}

export function streamingFence(language: string, raw: string, closed: boolean): ReactNode {
  const fence = fences.get(language);
  if (fence === undefined) return null;
  switch (fence.streaming) {
    case "code":
      return null;
    case "block":
      return fence.render(raw, closed);
    case "render":
      return raw.trim() ? fence.render(raw, closed) : null;
    case "placeholder":
      return (raw.trim() ? fence.render(raw, closed) : null) ?? fence.placeholder(raw, closed);
  }
}
