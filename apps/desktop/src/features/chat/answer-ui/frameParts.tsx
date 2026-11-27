import { useMutationState } from "@/hooks/useMutationState";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useMemo, useRef, useState } from "react";
import { useIsStreaming, type ComponentRenderer } from "@openuidev/react-lang";
import { AnimatePresence } from "motion/react";
import { ChartSpec, DiagramSpec, type PartProps } from "@arden-hq/answer-ui";
import type { VisualizationLibrary } from "@arden-hq/protocol";
import { sendMessage } from "@/actions/send-message";
import { Download } from "@/components/icons";
import { HoverActions } from "@/components/ui/ExpandSheet";
import { Button } from "@/components/ui/Button";
import { VisualizationAction } from "@/features/chat/components/Visualization";
import {
  useVisualizationFrame,
  VISUALIZATION_FRAME_SRC,
  BRIDGE_METHOD
} from "@/features/chat/hooks/useVisualizationFrame";
import {
  buildSrcdoc,
  hostTheme,
  snapshotThemeVars,
  VISUALIZATION_SANDBOX,
  type VisualizationLibrarySources
} from "@/features/chat/lib/srcdoc";
import {
  loadVisualizationFontFaces,
  loadVisualizationLibrarySources
} from "@/features/chat/lib/visualizationLibraries";
import { useLatest } from "@/lib/react/useLatest";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { linksBridge } from "@/lib/desktop/bridge";
import { downloadText } from "@/lib/dom/sessionExport";
import { cutText, foldSpace } from "@arden-hq/std/text";
import { useMirror } from "@/lib/react/useMirror";

type SpecKind = "chart" | "diagram";

const NO_LIBRARIES: readonly VisualizationLibrary[] = [];

function useSrcdoc(html: string | undefined, libraries: readonly VisualizationLibrary[]): string {
  const [sources, setSources] = useState<
    { readonly libraries: VisualizationLibrarySources; readonly fontFaces: string } | undefined
  >(undefined);
  const wantsD3 = libraries.includes("d3");
  useAsyncWork(
    (signal) =>
      Promise.all([
        loadVisualizationLibrarySources(wantsD3 ? ["d3"] : []),
        loadVisualizationFontFaces()
      ]).then(([librarySources, fontFaces]) => {
        if (!signal.aborted) setSources({ libraries: librarySources, fontFaces });
      }),
    [wantsD3]
  );
  return useMemo(() => {
    if (html === undefined || sources === undefined) return "";
    return buildSrcdoc({
      html,
      themeVars: snapshotThemeVars(document.documentElement),
      theme: hostTheme(document.documentElement),
      libraries: wantsD3 ? ["d3"] : [],
      librarySources: sources.libraries,
      fontFaces: sources.fontFaces
    });
  }, [html, sources, wantsD3]);
}

const RESERVED_HEIGHT: Record<SpecKind, number> = { chart: 230, diagram: 120 };

function usePlaced(measured: boolean, height: number | null): boolean {
  const [placed, setPlaced] = useState(false);
  useAfterFrames(() => setPlaced(true), placed || !measured ? null : 2, { restartOn: [height] });
  return placed;
}

const SPEC_HOSTS: Record<SpecKind, string> = {
  chart: '<div id="arden-spec" class="chart"></div>',
  diagram: '<div id="arden-spec"></div>'
};

const AU_FRAME =
  "surface-panel px-[var(--au-inset)] py-[var(--au-inset-block)] flex flex-col gap-2 min-w-0";
const AU_FRAME_DOC =
  'block w-full border-0 data-[placed]:transition-[height] data-[placed]:duration-[var(--motion-snap)] data-[placed]:ease-[var(--smooth-out)] [[data-reduce-motion="true"]_&]:transition-none';

function SpecFrame({
  kind,
  title,
  spec
}: {
  readonly kind: SpecKind;
  readonly title: string;
  readonly spec: unknown;
}) {
  const streaming = useIsStreaming();
  const srcdoc = useSrcdoc(SPEC_HOSTS[kind], NO_LIBRARIES);
  const checked = useMemo(
    () => (kind === "chart" ? ChartSpec.safeParse(spec) : DiagramSpec.safeParse(spec)),
    [kind, spec]
  );
  const shown = streaming || !checked.success ? undefined : checked.data;
  const shownKey = shown === undefined ? undefined : JSON.stringify(shown);
  const shownRef = useLatest(shown);
  const ready = useRef(false);
  const sizing = useRef(false);
  const [drawn, setDrawn] = useState(false);
  const { frame, height, initialize, post } = useVisualizationFrame({
    srcdoc,
    onEvent: (event) => {
      if (event.kind === "drawn") sizing.current = true;
      if (event.kind === "resized" && sizing.current) setDrawn(true);
      if (event.kind !== "ready") return;
      ready.current = true;
      if (shownRef.current !== undefined)
        post(BRIDGE_METHOD.specChanged, { kind, spec: shownRef.current });
    }
  });
  useMirror(
    shownKey,
    (key) => {
      if (ready.current && key !== undefined)
        post(BRIDGE_METHOD.specChanged, { kind, spec: shownRef.current });
    },
    { restartOn: [kind, shownRef, post] }
  );
  const placed = usePlaced(drawn, height);
  const problem = !streaming && !checked.success ? checked.error.issues[0] : undefined;
  const waiting = !drawn && problem === undefined;
  return (
    <div
      className={AU_FRAME}
      data-surface-level="2"
      data-kind={kind}
      style={
        waiting ? { minHeight: `calc(${RESERVED_HEIGHT[kind]}px + 2 * var(--space-3))` } : undefined
      }
    >
      <iframe
        ref={frame}
        onLoad={initialize}
        sandbox={VISUALIZATION_SANDBOX}
        src={VISUALIZATION_FRAME_SRC}
        title={title}
        style={{ height: drawn && problem === undefined ? (height ?? 0) : 0 }}
        className={AU_FRAME_DOC}
        data-placed={placed ? "" : undefined}
      />
      {problem !== undefined ? (
        <div className="[font:var(--type-meta)] text-muted">
          This {kind} can’t be drawn: {problem.message}
        </div>
      ) : null}
    </div>
  );
}

export const ChartPart: ComponentRenderer<PartProps<"Chart">> = ({ props }) => (
  <SpecFrame kind="chart" title={titleOf(props.spec, "Chart")} spec={props.spec} />
);

export const DiagramPart: ComponentRenderer<PartProps<"Diagram">> = ({ props }) => (
  <SpecFrame kind="diagram" title={titleOf(props.spec, "Diagram")} spec={props.spec} />
);

function titleOf(spec: unknown, fallback: string): string {
  const title =
    typeof spec === "object" && spec !== null && "title" in spec ? spec.title : undefined;
  return typeof title === "string" && title !== "" ? title : fallback;
}

const APP_MIN_HEIGHT = 80;
const APP_MAX_HEIGHT = 1_600;

export const AppPart: ComponentRenderer<PartProps<"App">> = ({ props }) => {
  const streaming = useIsStreaming();
  const srcdoc = useSrcdoc(streaming ? undefined : props.html, props.libraries ?? NO_LIBRARIES);
  const [promptText, setPromptText] = useState<string | undefined>(undefined);
  const [linkUrl, setLinkUrl] = useState<string | undefined>(undefined);
  const { error: failure, fail: setFailure } = useMutationState();
  const { frame, height, initialize } = useVisualizationFrame({
    srcdoc,
    onEvent: (event) => {
      if (event.kind === "error") setFailure(event.message);
      else if (event.kind === "prompt") setPromptText(event.text);
      else if (event.kind === "open-link") setLinkUrl(event.url);
    }
  });
  const reserved =
    typeof props.height === "number" && Number.isFinite(props.height)
      ? Math.min(Math.max(props.height, APP_MIN_HEIGHT), APP_MAX_HEIGHT)
      : undefined;
  const shownHeight =
    srcdoc === "" || height === null ? (reserved ?? 0) : Math.min(height, APP_MAX_HEIGHT);
  const placed = usePlaced(srcdoc !== "" && height !== null, height);
  return (
    <div className={AU_FRAME} data-surface-level="2" data-reveal-scope data-kind="app">
      {srcdoc !== "" ? (
        <HoverActions>
          <Button
            iconOnly
            size="xs"
            shape="circle"
            title="Export as an HTML file"
            onClick={() =>
              downloadText({
                content: srcdoc,
                filename: `${fileName(props.title)}.html`,
                mediaType: "text/html"
              })
            }
          >
            <Download />
          </Button>
        </HoverActions>
      ) : null}
      <iframe
        ref={frame}
        onLoad={initialize}
        sandbox={VISUALIZATION_SANDBOX}
        src={VISUALIZATION_FRAME_SRC}
        title={props.title}
        style={{ height: shownHeight }}
        className={AU_FRAME_DOC}
        data-placed={placed ? "" : undefined}
      />
      {failure !== null ? (
        <div className="[font:var(--type-meta)] text-muted">This app stopped: {failure}</div>
      ) : null}
      <AnimatePresence initial={false}>
        {promptText !== undefined && (
          <VisualizationAction
            key="prompt"
            label="Send to chat:"
            value={promptText}
            confirmLabel="Send to chat"
            onDismiss={() => setPromptText(undefined)}
            onConfirm={() => {
              void sendMessage(promptText, { sentFrom: "visualization" });
              setPromptText(undefined);
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {linkUrl !== undefined && (
          <VisualizationAction
            key="link"
            label="Open link:"
            value={linkUrl}
            confirmLabel="Open link"
            onDismiss={() => setLinkUrl(undefined)}
            onConfirm={() => {
              void linksBridge().openExternal(linkUrl);
              setLinkUrl(undefined);
            }}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

const fileName = (title: string) =>
  cutText(foldSpace(title.replace(/[/\\:*?"<>|]+/g, " ")), 80, { suffix: "" }) || "App";
