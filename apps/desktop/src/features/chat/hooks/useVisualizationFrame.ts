import type { ValueTable } from "@/lib/valueTable";
import { useEventListener } from "@/lib/react/useEventListener";
import { useCallback, useRef, useState } from "react";
import { hostContext, hostTheme } from "@/features/chat/lib/srcdoc";
import { useLatest } from "@/lib/react/useLatest";
import { useMutationObserver } from "@/lib/react/observeLayout";
import { useMirror } from "@/lib/react/useMirror";

export const VISUALIZATION_FRAME_SRC = "visualization-frame.html";

const MIN_HEIGHT = 56;
const MAX_HEIGHT = 20_000;

export type FrameEvent =
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "prompt"; readonly text: string }
  | { readonly kind: "open-link"; readonly url: string }
  | { readonly kind: "ready" }
  | { readonly kind: "drawn" }
  | { readonly kind: "resized" };

export const FRAME_EVENT_KIND: ValueTable<FrameEvent["kind"]> = {
  ready: "ready",
  prompt: "prompt",
  error: "error",
  openLink: "open-link",
  drawn: "drawn",
  resized: "resized"
};

const JSON_RPC_VERSION = "2.0";

export const BRIDGE_METHOD = {
  init: "ui/init",
  hostContextChanged: "ui/host-context-changed",
  sizeChanged: "ui/size-changed",
  error: "ui/error",
  openLink: "ui/open-link",
  prompt: "ui/prompt",
  documentReady: "ui/document-ready",
  specDrawn: "ui/spec-drawn",
  specChanged: "ui/spec-changed"
} as const;
type BridgeMethod = (typeof BRIDGE_METHOD)[keyof typeof BRIDGE_METHOD];

interface BridgeMessage {
  readonly jsonrpc?: unknown;
  readonly method?: unknown;
  readonly params?: {
    readonly height?: unknown;
    readonly text?: unknown;
    readonly url?: unknown;
    readonly message?: unknown;
  };
}

export type UseVisualizationFrameResult = {
  frame: React.RefObject<HTMLIFrameElement | null>;
  height: number | null;
  initialize: () => void;
  post: (method: BridgeMethod, params: unknown) => void;
};

export function useVisualizationFrame({
  srcdoc,
  onEvent
}: {
  readonly srcdoc: string;
  readonly onEvent: (event: FrameEvent) => void;
}): UseVisualizationFrameResult {
  const frame = useRef<HTMLIFrameElement>(null);
  const loaded = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState<number | null>(null);
  const srcdocRef = useLatest(srcdoc);
  const onEventRef = useLatest(onEvent);
  const ready = srcdoc !== "";

  const initialize = useCallback(() => {
    loaded.current = frame.current;
    if (srcdocRef.current === "") return;
    const context = hostContext(document.documentElement, MAX_HEIGHT);
    if (frame.current) frame.current.style.colorScheme = context.theme;
    frame.current?.contentWindow?.postMessage(
      {
        jsonrpc: JSON_RPC_VERSION,
        method: BRIDGE_METHOD.init,
        params: { srcdoc: srcdocRef.current, ...context }
      },
      "*"
    );
  }, [srcdocRef]);

  const post = useCallback((method: BridgeMethod, params: unknown) => {
    frame.current?.contentWindow?.postMessage({ jsonrpc: JSON_RPC_VERSION, method, params }, "*");
  }, []);

  useMirror(
    srcdoc,
    () => {
      if (loaded.current !== null && loaded.current === frame.current) initialize();
    },
    { restartOn: [initialize] }
  );

  useEventListener(
    window,
    "message",
    (event) => {
      if (event.source !== frame.current?.contentWindow) return;
      const message = event.data as BridgeMessage | null;
      if (message?.jsonrpc !== JSON_RPC_VERSION) return;
      const report = onEventRef.current;
      switch (message.method) {
        case BRIDGE_METHOD.sizeChanged: {
          const reported = message.params?.height;
          if (typeof reported === "number" && Number.isFinite(reported)) {
            setHeight(Math.min(Math.max(reported, MIN_HEIGHT), MAX_HEIGHT));
            report({ kind: "resized" });
          }
          return;
        }
        case BRIDGE_METHOD.error: {
          const text = message.params?.message;
          if (typeof text === "string" && text.trim())
            report({ kind: "error", message: text.trim().slice(0, 500) });
          return;
        }
        case BRIDGE_METHOD.openLink: {
          const url = message.params?.url;
          if (typeof url === "string" && /^https?:\/\//.test(url))
            report({ kind: "open-link", url });
          return;
        }
        case BRIDGE_METHOD.prompt: {
          const text = message.params?.text;
          if (typeof text === "string" && text.trim())
            report({ kind: "prompt", text: text.trim() });
          return;
        }
        case BRIDGE_METHOD.documentReady:
          report({ kind: "ready" });
          return;
        case BRIDGE_METHOD.specDrawn:
          report({ kind: "drawn" });
      }
    },
    { enabled: ready }
  );

  useMutationObserver(
    () => [document.documentElement],
    () => {
      const root = document.documentElement;
      if (frame.current) frame.current.style.colorScheme = hostTheme(root);
      post(BRIDGE_METHOD.hostContextChanged, hostContext(root, MAX_HEIGHT));
    },
    {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-accent", "data-reduce-motion"]
    },
    [post],
    { enabled: ready }
  );

  return { frame, height, initialize, post };
}
