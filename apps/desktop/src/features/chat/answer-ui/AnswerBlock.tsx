import { use, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { completeStatements, guardBlock } from "@arden-hq/answer-ui";
import { answerBlockBodies } from "@arden-hq/protocol/chat";
import { Renderer, type ParseResult } from "@openuidev/react-lang";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { MOTION } from "@/lib/motion/tokens";
import { AnswerBlockPending } from "@/features/chat/answer-ui/AnswerBlockPending";
import { answerLibrary } from "@/features/chat/answer-ui/answerLibrary";
import {
  AnswerBlockHostContext,
  AnswerBlockReadyContext,
  AnswerBlockSnapContext
} from "@/features/chat/answer-ui/blockHost";
import {
  blockOrdinal,
  sameBodyBefore,
  trackDrawnBlock
} from "@/features/chat/answer-ui/blockIdentity";
import {
  answerBlockRead,
  flushAnswerBlock,
  loadAnswerBlockStates,
  savedAnswerBlock,
  useAnswerBlockLoads,
  writeAnswerBlock,
  type AnswerBlockAddress
} from "@/stores/answerBlockState";
import type { AnswerBlockValues } from "@/api/answerBlocks";
import { toolResultProvider } from "@/features/chat/answer-ui/toolResults";
import "@/features/chat/answer-ui/answer-ui.css";

export default function AnswerBlock({
  body,
  closed
}: {
  readonly body: string;
  readonly closed: boolean;
}) {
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
  useEffect(() => {
    if (!closed) return undefined;
    const timer = setTimeout(() => setEnterDone(true), MOTION.sheet * 1000);
    return () => clearTimeout(timer);
  }, [closed]);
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
        : { sessionId: host.sessionId, messageId: host.messageId, blockIndex: ordinal },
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
  useEffect(() => {
    if (!snap) return undefined;
    // Motion comes back once the landed values have been drawn: react-lang
    // seeds its store in an effect, so that takes one more render.
    let next = 0;
    const first = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => setDrawnState(initialState));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(next);
    };
  }, [snap, initialState]);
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
  useEffect(() => {
    if (address === undefined) return undefined;
    if (unsaved.current !== undefined) {
      writeAnswerBlock(address, unsaved.current);
      unsaved.current = undefined;
    }
    void loadAnswerBlockStates(address.sessionId);
    return () => flushAnswerBlock(address);
  }, [address]);
  const sessionId = host?.sessionId;
  const toolProvider = useMemo(
    () => (sessionId === undefined ? null : toolResultProvider(sessionId)),
    [sessionId]
  );
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- react-lang fills its store in a passive effect; a state update from a layout effect makes React run that effect and render again before the first paint, so the first frame drawn already has the block's values
    setReady(true);
  }, []);
  useLayoutEffect(() => {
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

/** The block's values from react-lang's store snapshot: each `$name`, and the
 *  choice of each control that binds no `$variable`, which react-lang files
 *  under the control's field name as `{ value, componentType }` (saved as
 *  `{ value }`; the server keeps only fields the block's controls own). The
 *  store holds JSON values only: literals from the block and what its
 *  controls set. */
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
