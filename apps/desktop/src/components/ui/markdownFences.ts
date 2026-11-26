import { createContext, type ReactNode } from "react";

type FenceDraw = (raw: string, closed: boolean) => ReactNode;

export const FenceTail = createContext<string | undefined>(undefined);

const FENCE_STREAMING = {
  code: "code",
  placeholder: "placeholder",
  block: "block",
  render: "render"
} as const;

type FenceStreaming = (typeof FENCE_STREAMING)[keyof typeof FENCE_STREAMING];

export type FenceRenderer =
  | {
      streaming: Exclude<FenceStreaming, typeof FENCE_STREAMING.placeholder>;
      render: FenceDraw;
    }
  | { streaming: typeof FENCE_STREAMING.placeholder; render: FenceDraw; placeholder: FenceDraw };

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
    case FENCE_STREAMING.code:
      return null;
    case FENCE_STREAMING.block:
      return fence.render(raw, closed);
    case FENCE_STREAMING.render:
      return raw.trim() ? fence.render(raw, closed) : null;
    case FENCE_STREAMING.placeholder:
      return (raw.trim() ? fence.render(raw, closed) : null) ?? fence.placeholder(raw, closed);
  }
}
