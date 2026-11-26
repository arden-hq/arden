import type { ValueTable } from "@/lib/valueTable";
import { useMemo, useState, type ReactNode } from "react";
import { linksBridge } from "@/lib/desktop/bridge";
import clsx from "clsx";
import { AnimatePresence } from "motion/react";
import { sendMessage } from "@/actions/send-message";
import {
  visualizationContentApi,
  visualizationManifestApi,
  type VisualizationManifest
} from "@/api/visualizations";
import { Maximize2 } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { ExpandSheet, HoverActions } from "@/components/ui/ExpandSheet";
import { ImageGroup } from "@/components/ui/ImageGroup";
import { useImageGroupMember } from "@/components/ui/imageGroupMember";
import { Skeleton } from "@/components/ui/Skeleton";
import {
  buildSrcdoc,
  hostTheme,
  snapshotThemeVars,
  VISUALIZATION_SANDBOX
} from "@/features/chat/lib/srcdoc";
import {
  useVisualizationFrame,
  VISUALIZATION_FRAME_SRC,
  FRAME_EVENT_KIND
} from "@/features/chat/hooks/useVisualizationFrame";
import {
  loadVisualizationFontFaces,
  loadVisualizationLibrarySources
} from "@/features/chat/lib/visualizationLibraries";
import type { VisualizationReference } from "@/features/chat/lib/visualizationReference";
import { PresenceRise } from "@/components/ui/PresenceRise";
import { userErrorText } from "@/lib/format/userErrorText";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { VISUALIZATION_KIND, VISUALIZATION_MODE } from "@/lib/protocolValues/visualizations";

type LoadedVisualization =
  | {
      readonly kind: "html";
      readonly manifest: VisualizationManifest;
      readonly html: string;
      readonly librarySources: Awaited<ReturnType<typeof loadVisualizationLibrarySources>>;
      readonly fontFaces: string;
    }
  | { readonly kind: "image"; readonly manifest: VisualizationManifest; readonly url: string };

const LOADED_VISUALIZATION_KIND: ValueTable<LoadedVisualization["kind"]> = {
  image: "image",
  html: "html"
};

type SettledRead =
  | { readonly request: string; readonly loaded: LoadedVisualization }
  | { readonly request: string; readonly loadError: string };
interface FrameFailure {
  readonly request: string;
  readonly message: string;
}

export function Visualization({
  sessionId,
  reference,
  variant = "inline"
}: {
  readonly sessionId: string;
  readonly reference: VisualizationReference;
  readonly variant?: VisualizationVariant;
}): React.JSX.Element {
  const inModal = variant === VISUALIZATION_VARIANT.modal;
  const request = `${sessionId}\u0000${reference.ref}`;
  const [settled, setSettled] = useState<SettledRead | null>(null);
  const [frameFailure, setFrameFailure] = useState<FrameFailure | null>(null);
  const current = settled?.request === request ? settled : null;
  const loaded = current !== null && "loaded" in current ? current.loaded : null;
  const loadError = current !== null && "loadError" in current ? current.loadError : null;
  const frameError = frameFailure?.request === request ? frameFailure.message : null;
  const [expanded, setExpanded] = useState(false);
  const [promptText, setPromptText] = useState<string | null>(null);
  const [linkUrl, setLinkUrl] = useState<string | null>(null);

  useAsyncWork(
    (signal) =>
      Promise.all([
        visualizationManifestApi(sessionId, reference.ref),
        visualizationContentApi(sessionId, reference.ref)
      ])
        .then(async ([manifest, content]) => {
          if (signal.aborted) return;
          if (manifest.kind === VISUALIZATION_KIND.html) {
            const [html, librarySources, fontFaces] = await Promise.all([
              content.text(),
              loadVisualizationLibrarySources(manifest.libraries),
              loadVisualizationFontFaces()
            ]);
            if (!signal.aborted)
              setSettled({
                request,
                loaded: { kind: "html", manifest, html, librarySources, fontFaces }
              });
            return;
          }
          const url = URL.createObjectURL(content);
          signal.addEventListener("abort", () => URL.revokeObjectURL(url));
          setSettled({ request, loaded: { kind: "image", manifest, url } });
        })
        .catch((error: unknown) => {
          if (!signal.aborted)
            setSettled({
              request,
              loadError: userErrorText(error, "Visualization is unavailable")
            });
        }),
    [sessionId, reference.ref, request]
  );

  const srcdoc = useMemo(
    () =>
      loaded?.kind === LOADED_VISUALIZATION_KIND.html
        ? buildSrcdoc({
            html: loaded.html,
            themeVars: snapshotThemeVars(document.documentElement),
            theme: hostTheme(document.documentElement),
            libraries: loaded.manifest.libraries,
            librarySources: loaded.librarySources,
            fontFaces: loaded.fontFaces
          })
        : "",
    [loaded]
  );
  const { frame, height, initialize } = useVisualizationFrame({
    srcdoc,
    onEvent: (event) => {
      if (event.kind === FRAME_EVENT_KIND.error)
        setFrameFailure({ request, message: event.message });
      else if (event.kind === FRAME_EVENT_KIND.openLink) setLinkUrl(event.url);
      else if (event.kind === FRAME_EVENT_KIND.prompt) setPromptText(event.text);
    }
  });

  const title = loaded?.manifest.title || reference.title || "Visualization";
  const summary = loaded?.manifest.summary || reference.summary;
  const fallback = loadError !== null || frameError !== null;
  const renderContent = (): ReactNode => {
    if (loaded === null) {
      if (fallback) {
        return (
          <Callout tone="neutral" title={title}>
            {summary || "This visualization is unavailable."}
          </Callout>
        );
      }
      return (
        <div className="py-3">
          <Skeleton height="10rem" />
        </div>
      );
    }
    if (frameError !== null) {
      return (
        <Callout tone="bad" title={title}>
          {loaded.kind === LOADED_VISUALIZATION_KIND.image
            ? "This image could not be loaded."
            : summary || "This visualization could not be displayed."}
        </Callout>
      );
    }
    if (loaded.kind === LOADED_VISUALIZATION_KIND.image) {
      return (
        <img
          src={loaded.url}
          onError={() => setFrameFailure({ request, message: "Image could not be loaded" })}
          alt={summary || title}
          className="image-edge block h-auto max-w-full rounded-inner object-contain"
        />
      );
    }
    return (
      <iframe
        ref={frame}
        onLoad={initialize}
        sandbox={VISUALIZATION_SANDBOX}
        src={VISUALIZATION_FRAME_SRC}
        title={title}
        style={{ height: height ?? 0 }}
        className="block w-full border-0 transition-[height] duration-panel ease-out motion-reduce:transition-none"
      />
    );
  };
  const content = renderContent();

  const modal = !inModal && loaded !== null && loaded.kind !== LOADED_VISUALIZATION_KIND.image && (
    <ExpandSheet open={expanded} onClose={() => setExpanded(false)} title={title} fill>
      <Visualization sessionId={sessionId} reference={reference} variant="modal" />
    </ExpandSheet>
  );

  return (
    <section
      className={clsx(
        "board-visualization relative min-w-0",
        (loaded?.manifest.mode ?? reference.mode) === VISUALIZATION_MODE.wide &&
          "board-visualization--wide",
        inModal && "h-full"
      )}
      aria-label={title}
      data-reveal-scope
      data-visualization-ref={reference.ref}
    >
      {!inModal && loaded !== null && (
        <HoverActions>
          {loaded.kind === LOADED_VISUALIZATION_KIND.image ? (
            <ImageGroup>
              <ImageExpandButton src={loaded.url} alt={summary || title} />
            </ImageGroup>
          ) : (
            <Button
              iconOnly
              size="xs"
              shape="circle"
              title="Expand visualization"
              onClick={() => setExpanded(true)}
            >
              <Maximize2 />
            </Button>
          )}
        </HoverActions>
      )}
      {content}
      <AnimatePresence initial={false}>
        {promptText !== null && (
          <VisualizationAction
            key="prompt"
            label="Send to chat:"
            value={promptText}
            confirmLabel="Send to chat"
            onDismiss={() => setPromptText(null)}
            onConfirm={() => {
              void sendMessage(promptText, { sentFrom: "visualization" });
              setPromptText(null);
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {linkUrl !== null && (
          <VisualizationAction
            key="link"
            label="Open link:"
            value={linkUrl}
            confirmLabel="Open link"
            onDismiss={() => setLinkUrl(null)}
            onConfirm={() => {
              void linksBridge().openExternal(linkUrl);
              setLinkUrl(null);
            }}
          />
        )}
      </AnimatePresence>
      {modal}
    </section>
  );
}

const VISUALIZATION_VARIANT = { inline: "inline", modal: "modal" } as const;
type VisualizationVariant = (typeof VISUALIZATION_VARIANT)[keyof typeof VISUALIZATION_VARIANT];

export function VisualizationAction({
  label,
  value,
  confirmLabel,
  onConfirm,
  onDismiss
}: {
  readonly label: string;
  readonly value: string;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
}): React.JSX.Element {
  return (
    <PresenceRise className="mt-2 flex items-center gap-2 rounded-inner bg-surface-soft py-2 pl-3 pr-2 text-sm text-ink-soft">
      <span className="min-w-0 flex-1 truncate">
        {label} <code>{value}</code>
      </span>
      <Button variant="quiet" size="sm" onClick={onDismiss}>
        Cancel
      </Button>
      <Button variant="primary" size="sm" onClick={onConfirm}>
        {confirmLabel}
      </Button>
    </PresenceRise>
  );
}

function ImageExpandButton({ src, alt }: { readonly src: string; readonly alt: string }) {
  const { ref, open } = useImageGroupMember({ src, alt });
  return (
    <Button iconOnly ref={ref} size="xs" shape="circle" title="Expand visualization" onClick={open}>
      <Maximize2 />
    </Button>
  );
}
