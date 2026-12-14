import { createElement, use, useCallback, useMemo, useRef, useState } from "react";
import {
  ANSWER_PARTS,
  ANSWER_UI_ROOT,
  COMPONENT_NAMES,
  completeStatements,
  guardBlock,
  type ComponentName,
  type PartProps
} from "@arden-hq/answer-ui";
import { answerBlockBodies } from "@arden-hq/protocol/chat";
import type { ParseResult } from "@openuidev/lang-core";
import { Renderer, createLibrary, type ComponentRenderer } from "@openuidev/react-lang";
import type { AnswerBlockValues } from "@/api/answerBlocks";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { MOTION } from "@/lib/motion/tokens";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useAfterFrames } from "@/lib/react/useFrames";
import { useTimeout } from "@/lib/react/useTimeout";
import {
  answerBlockRead,
  flushAnswerBlock,
  loadAnswerBlockStates,
  savedAnswerBlock,
  useAnswerBlockLoads,
  writeAnswerBlock,
  type AnswerBlockAddress
} from "@/stores/answerBlockState";
import {
  AnswerBlockPending,
  ButtonPart,
  ChecklistPart,
  ChildPart,
  CopyPart,
  GalleryPart,
  ImagePart,
  ListPart,
  OptionCardsPart,
  RowPart,
  RowsPart,
  SegmentedPart,
  SliderPart,
  StackPart,
  StepperPart,
  SwitchPart,
  TabsPart,
  VisualCardsPart
} from "./answerParts";
import {
  BarChartPart,
  CalloutPart,
  FormulaPart,
  HeaderPart,
  LineChartPart,
  MetricPart,
  PlotPart,
  StepPart,
  StepsPart,
  SummaryPart,
  TablePart,
  TilePart,
  TilesPart
} from "./figureParts";
import { AppPart, ChartPart, DiagramPart } from "./frameParts";
import {
  blockOrdinal,
  keyedRenderNode,
  sameBodyBefore,
  toolResultProvider,
  trackDrawnBlock
} from "./answerRuntime";
import {
  AnswerBlockHostContext,
  AnswerBlockReadyContext,
  AnswerBlockSnapContext
} from "./blockHost";
import "./answer-ui.css";

const RENDERERS = {
  Stack: StackPart,
  Header: HeaderPart,
  Option: ChildPart,
  Segmented: SegmentedPart,
  Slider: SliderPart,
  Switch: SwitchPart,
  Metric: MetricPart,
  Formula: FormulaPart,
  Summary: SummaryPart,
  BarChart: BarChartPart,
  Col: ChildPart,
  Table: TablePart,
  Callout: CalloutPart,
  Row: RowPart,
  List: ListPart,
  VisualCard: ChildPart,
  VisualCards: VisualCardsPart,
  OptionCard: ChildPart,
  OptionCards: OptionCardsPart,
  Tile: TilePart,
  Tiles: TilesPart,
  Step: StepPart,
  Steps: StepsPart,
  TabItem: ChildPart,
  Tabs: TabsPart,
  Photo: ChildPart,
  Gallery: GalleryPart,
  Stepper: StepperPart,
  CheckItem: ChildPart,
  Checklist: ChecklistPart,
  Copy: CopyPart,
  Series: ChildPart,
  LineChart: LineChartPart,
  Plot: PlotPart,
  Chart: ChartPart,
  Diagram: DiagramPart,
  App: AppPart,
  Rows: RowsPart,
  Image: ImagePart,
  Button: ButtonPart
} satisfies { readonly [K in ComponentName]: ComponentRenderer<PartProps<K>> };

function inBlock<R extends ComponentRenderer<never>>(Part: R): R {
  const part: ComponentRenderer<never> = Part;
  const InBlock: ComponentRenderer<never> = (props) =>
    use(AnswerBlockReadyContext)
      ? createElement(part, { ...props, renderNode: keyedRenderNode(props.renderNode) })
      : null;
  return InBlock as R;
}

const answerLibrary = createLibrary({
  root: ANSWER_UI_ROOT,
  components: COMPONENT_NAMES.map((name) => ({
    ...ANSWER_PARTS[name],
    component: inBlock(RENDERERS[name])
  }))
});

export default function AnswerBlock({
  body,
  closed
}: {
  readonly body: string;
  readonly closed: boolean;
}): React.JSX.Element {
  const host = use(AnswerBlockHostContext);
  const streaming = !closed;
  const guard = useMemo(() => guardBlock(body), [body]);
  const readable = guard.kind === "ok" || streaming;
  const whole = useMemo(() => {
    if (guard.kind !== "ok") return undefined;
    return closed ? body : completeStatements(body, guard.statements);
  }, [guard, closed, body]);
  const [lastWhole, setLastWhole] = useState(whole ?? "");
  if (whole !== undefined && whole !== lastWhole) setLastWhole(whole);
  const shown = whole ?? lastWhole;
  const [drawn, setDrawn] = useState(closed);
  const [enterDone, setEnterDone] = useState(closed);
  useTimeout(() => setEnterDone(true), closed ? MOTION.sheet * 1000 : null);
  const onParseResult = useCallback((result: ParseResult | null) => {
    const children = result?.root?.props["children"];
    if (Array.isArray(children) && children.length > 0) setDrawn(true);
  }, []);
  const element = useRef<HTMLDivElement | null>(null);
  const trackElement = useCallback(
    (node: HTMLDivElement | null) => {
      element.current = node;
      trackDrawnBlock(node, body);
    },
    [body]
  );
  const content = host?.content;
  const [occurrence, setOccurrence] = useState<number | undefined>(undefined);
  const ordinal = useMemo(
    () =>
      content === undefined || occurrence === undefined
        ? undefined
        : blockOrdinal(answerBlockBodies(content), body, occurrence),
    [content, body, occurrence]
  );
  const address = useMemo(
    (): AnswerBlockAddress | undefined =>
      host === null || ordinal === undefined || host.streaming
        ? undefined
        : {
            sessionId: host.sessionId,
            messageId: host.messageId,
            blockIndex: ordinal + host.blockIndexOffset
          },
    [host, ordinal]
  );
  const [readAtMount] = useState(() =>
    address === undefined ? undefined : answerBlockRead(address.sessionId)
  );
  if (readAtMount !== undefined) use(readAtMount);
  const loads = useAnswerBlockLoads(address?.sessionId);
  const initialState = useMemo(
    () => (address === undefined ? undefined : savedAnswerBlock(address)),
    // oxlint-disable-next-line react-hooks-js/exhaustive-deps -- `loads` moves when the chat's saved values land; that is the one time to read them again
    [address, loads]
  );
  const beingFixed = host?.beingFixed === true;
  const [drawnState, setDrawnState] = useState(initialState);
  const snap = initialState !== drawnState;
  useAfterFrames(() => setDrawnState(initialState), snap ? 2 : null, {
    restartOn: [initialState]
  });
  const unsaved = useRef<AnswerBlockValues | undefined>(undefined);
  const onStateUpdate = useCallback(
    (snapshot: Record<string, unknown>) => {
      if (beingFixed) return;
      const values = declaredValues(snapshot);
      if (address !== undefined) writeAnswerBlock(address, values);
      else if (closed) unsaved.current = values;
    },
    [address, beingFixed, closed]
  );
  useAsyncWork(
    (signal) => {
      if (address === undefined) return;
      if (unsaved.current !== undefined) {
        writeAnswerBlock(address, unsaved.current);
        unsaved.current = undefined;
      }
      signal.addEventListener("abort", () => flushAnswerBlock(address));
      return loadAnswerBlockStates(address.sessionId);
    },
    [address]
  );
  const sessionId = host?.sessionId;
  const toolProvider = useMemo(
    () => (sessionId === undefined ? null : toolResultProvider(sessionId)),
    [sessionId]
  );
  const [ready, setReady] = useState(false);
  useAfterLayout(() => {
    setReady(true);
  }, []);
  useAfterLayout(() => {
    if (content === undefined) return;
    const node = element.current;
    const container = node?.closest("[data-answer-host]") ?? null;
    if (node === null || container === null) return;
    setOccurrence(sameBodyBefore(node, container));
  }, [body, content]);
  if (!readable) return <pre className="whitespace-pre-wrap break-words">{body}</pre>;
  return (
    <div
      ref={trackElement}
      className="au-host au-block"
      data-answer-block=""
      data-streaming={enterDone ? undefined : ""}
      data-snap={snap ? "" : undefined}
      data-message-id={host?.messageId}
      data-block={ordinal}
    >
      {streaming && !drawn ? <AnswerBlockPending /> : null}
      <ErrorBoundary
        label="answer-ui"
        resetKey={shown}
        fallback={() => <pre className="whitespace-pre-wrap break-words">{body}</pre>}
      >
        <AnswerBlockReadyContext value={ready}>
          <AnswerBlockSnapContext value={snap}>
            <Renderer
              response={shown}
              library={answerLibrary}
              isStreaming={streaming}
              onParseResult={onParseResult}
              {...(initialState === undefined ? {} : { initialState })}
              onStateUpdate={onStateUpdate}
              toolProvider={toolProvider}
              queryLoader={false}
              publishObservability={false}
            />
          </AnswerBlockSnapContext>
        </AnswerBlockReadyContext>
      </ErrorBoundary>
    </div>
  );
}

function declaredValues(snapshot: Record<string, unknown>): AnswerBlockValues {
  return Object.fromEntries(
    Object.entries(snapshot).flatMap(([key, value]) => {
      if (key.startsWith("$")) return isJson(value) ? [[key, value]] : [];
      if (typeof value !== "object" || value === null || !("value" in value)) return [];
      return isJson(value.value) ? [[key, { value: value.value }]] : [];
    })
  );
}

function isJson(value: unknown): value is AnswerBlockValues[string] {
  if (value === null || ["string", "boolean"].includes(typeof value)) return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJson);
  return typeof value === "object" && Object.values(value).every(isJson);
}
