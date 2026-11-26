import type { ChatOpenServerTiming } from "@arden-hq/protocol/chat-open-timing";

const DEV = import.meta.env.DEV !== false;
const TRACE_LIMIT = 200;
const EVENT_LIMIT = 100;
const RECORDED_MARKER_LIMIT = 2_000;
export const CHAT_ENTRY_PLACING = "placing";

const CHAT_OPEN_PHASE = {
  selected: "selected",
  streamQueued: "stream_queued",
  streamAttempt: "stream_attempt",
  streamConnected: "stream_connected",
  serverPrepared: "server_prepared",
  snapshotReceived: "snapshot_received",
  authoritativeInstalled: "authoritative_installed",
  authoritativeWaitDone: "authoritative_wait_done",
  positioned: "positioned",
  firstReadableFrame: "first_readable_frame",
  streamFailed: "stream_failed",
  canceled: "canceled",
  failed: "failed"
} as const;
export type ChatOpenPhase = (typeof CHAT_OPEN_PHASE)[keyof typeof CHAT_OPEN_PHASE];

interface ChatOpenEvent {
  readonly phase: ChatOpenPhase;
  readonly elapsedMs: number;
  readonly attemptId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly serverTimingsMs?: Readonly<Partial<Record<ChatOpenServerTiming, number>>> | undefined;
}

export interface ChatOpenTrace {
  readonly navigationId: string;
  readonly sessionId: string;
  readonly warm: boolean;
  status: ChatOpenTraceStatus;
  readonly events: ChatOpenEvent[];
}

const CHAT_OPEN_TRACE_STATUS = {
  opening: "opening",
  visible: "visible",
  canceled: "canceled",
  failed: "failed"
} as const;
type ChatOpenTraceStatus = (typeof CHAT_OPEN_TRACE_STATUS)[keyof typeof CHAT_OPEN_TRACE_STATUS];

const traces: ChatOpenTrace[] = [];
let current: { trace: ChatOpenTrace; startedMs: number; attemptIds: Set<string> } | undefined;
let recording = false;
let recordingEpoch = 0;
let recordedMarkers = 0;

function recordChatOpenMarker({
  phase,
  navigationId,
  requestId,
  durationMs,
  serverTimingsMs
}: {
  readonly phase: ChatOpenPhase;
  readonly navigationId: string;
  readonly requestId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly serverTimingsMs?: Readonly<Partial<Record<ChatOpenServerTiming, number>>> | undefined;
}): void {
  if (!recording) return;
  const marker = `arden:chat-open:${phase}`;
  if (recordedMarkers >= RECORDED_MARKER_LIMIT) return;
  performance.measure(marker, {
    start: performance.now(),
    duration: 0,
    detail: {
      navigationId,
      ...(requestId === undefined ? {} : { requestId }),
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(serverTimingsMs === undefined ? {} : { serverTimingsMs })
    }
  });
  performance.clearMeasures(marker);
  recordedMarkers += 1;
}

export function setChatOpenRecording(active: boolean): void {
  if (recording === active) return;
  recording = active;
  recordingEpoch += 1;
  if (active) {
    recordedMarkers = 0;
    resetChatOpenTraces();
  }
}

export function chatOpenRecordingEpoch(): number | undefined {
  return recording ? recordingEpoch : undefined;
}

export function beginChatOpen({
  sessionId,
  warm,
  signal
}: {
  readonly sessionId: string;
  readonly warm: boolean;
  readonly signal: AbortSignal;
}): string | undefined {
  if (!DEV && !recording) return undefined;
  finishChatOpen("canceled");
  const trace: ChatOpenTrace = {
    navigationId: crypto.randomUUID(),
    sessionId,
    warm,
    status: "opening",
    events: [{ phase: "selected", elapsedMs: 0 }]
  };
  current = { trace, startedMs: performance.now(), attemptIds: new Set() };
  recordChatOpenMarker({ phase: "selected", navigationId: trace.navigationId });
  traces.push(trace);
  if (traces.length > TRACE_LIMIT) traces.splice(0, traces.length - TRACE_LIMIT);
  signal.addEventListener(
    "abort",
    () => {
      if (current?.trace !== trace) return;
      finishChatOpen("canceled");
      current = undefined;
    },
    { once: true }
  );
  return trace.navigationId;
}

export function currentChatOpenNavigationId(sessionId: string): string | undefined {
  return current?.trace.sessionId === sessionId &&
    current.trace.status === CHAT_OPEN_TRACE_STATUS.opening
    ? current.trace.navigationId
    : undefined;
}

export function beginChatOpenAttempt({
  sessionId,
  generation
}: {
  readonly sessionId: string;
  readonly generation: number;
}): string | undefined {
  if (
    (!DEV && !recording) ||
    current?.trace.sessionId !== sessionId ||
    current.trace.status !== CHAT_OPEN_TRACE_STATUS.opening
  )
    return undefined;
  const attemptId = `${current.trace.navigationId}:${generation}:${current.attemptIds.size + 1}`;
  current.attemptIds.add(attemptId);
  markChatOpen({ sessionId, phase: "stream_queued", attemptId });
  return attemptId;
}

export function markChatOpen({
  sessionId,
  phase,
  navigationId,
  attemptId,
  requestId,
  durationMs,
  serverTimingsMs
}: {
  readonly sessionId: string;
  readonly phase: ChatOpenPhase;
  readonly navigationId?: string | undefined;
  readonly attemptId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly durationMs?: number | undefined;
  readonly serverTimingsMs?: Readonly<Partial<Record<ChatOpenServerTiming, number>>> | undefined;
}): void {
  if (
    (!DEV && !recording) ||
    current?.trace.sessionId !== sessionId ||
    current.trace.status !== CHAT_OPEN_TRACE_STATUS.opening
  )
    return;
  if (navigationId !== undefined && navigationId !== current.trace.navigationId) return;
  if (attemptId !== undefined && !current.attemptIds.has(attemptId)) return;
  if (current.trace.events.some((event) => event.phase === phase && event.attemptId === attemptId))
    return;
  if (current.trace.events.length >= EVENT_LIMIT) current.trace.events.splice(1, 1);
  current.trace.events.push({
    phase,
    elapsedMs: performance.now() - current.startedMs,
    ...(attemptId === undefined ? {} : { attemptId }),
    ...(requestId === undefined ? {} : { requestId }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(serverTimingsMs === undefined ? {} : { serverTimingsMs })
  });
  recordChatOpenMarker({
    phase,
    navigationId: current.trace.navigationId,
    requestId,
    durationMs,
    serverTimingsMs
  });
  if (phase === CHAT_OPEN_PHASE.firstReadableFrame) current.trace.status = "visible";
}

function finishChatOpen(status: "canceled" | "failed"): void {
  if (current?.trace.status !== CHAT_OPEN_TRACE_STATUS.opening) return;
  markChatOpen({
    sessionId: current.trace.sessionId,
    navigationId: current.trace.navigationId,
    phase: status
  });
  current.trace.status = status;
}

export function failChatOpen(sessionId: string, navigationId?: string): void {
  if (
    (!DEV && !recording) ||
    current?.trace.sessionId !== sessionId ||
    current.trace.status !== CHAT_OPEN_TRACE_STATUS.opening
  )
    return;
  if (navigationId !== undefined && navigationId !== current.trace.navigationId) return;
  finishChatOpen("failed");
}

export function chatOpenTraces(): readonly ChatOpenTrace[] {
  return traces.map((trace) => ({ ...trace, events: trace.events.map((event) => ({ ...event })) }));
}

export function resetChatOpenTraces(): void {
  traces.length = 0;
  current = undefined;
}

export function traceChatScrollWrite({
  owner,
  element,
  top
}: {
  readonly owner: string;
  readonly element: HTMLElement;
  readonly top: number;
}): void {
  if (
    !recording ||
    recordedMarkers >= RECORDED_MARKER_LIMIT ||
    !element.matches(".board-chat__scroll")
  )
    return;
  const name = "arden:chat-scroll:write";
  performance.measure(name, {
    start: performance.now(),
    duration: 0,
    detail: {
      owner,
      from: element.scrollTop,
      to: top,
      height: element.scrollHeight,
      viewport: element.clientHeight,
      placing: element.dataset.entry === CHAT_ENTRY_PLACING,
      ghost: element.closest("[data-route-ghost]") !== null
    }
  });
  performance.clearMeasures(name);
  recordedMarkers += 1;
}

export function traceChatScrollFrame({
  element,
  positioned,
  placed,
  following
}: {
  readonly element: HTMLElement;
  readonly positioned: boolean;
  readonly placed: boolean;
  readonly following: boolean;
}): void {
  if (!recording || recordedMarkers >= RECORDED_MARKER_LIMIT || !element.isConnected) return;
  const box = element.getBoundingClientRect();
  const anchor = document
    .elementFromPoint(box.left + box.width / 2, box.top + 24)
    ?.closest<HTMLElement>("[data-id]");
  const ghost = element
    .closest(".workspace-route-host")
    ?.querySelector<HTMLElement>("[data-route-ghost] .board-chat__scroll");
  const name = "arden:chat-scroll:frame";
  performance.measure(name, {
    start: performance.now(),
    duration: 0,
    detail: {
      top: element.scrollTop,
      height: element.scrollHeight,
      viewport: element.clientHeight,
      boxTop: box.top,
      positioned,
      placed,
      following,
      anchor: anchor && element.contains(anchor) ? anchor.dataset.id : undefined,
      anchorTop:
        anchor && element.contains(anchor) ? anchor.getBoundingClientRect().top : undefined,
      ghostTop: ghost?.scrollTop,
      ghostOpacity: ghost
        ? getComputedStyle(ghost.closest("[data-route-ghost]") ?? ghost).opacity
        : undefined
    }
  });
  performance.clearMeasures(name);
  recordedMarkers += 1;
}

const measuredRows = new WeakMap<
  Element,
  { epoch: number; nodes: ReadonlyMap<string, { height: number; width: number }> }
>();

export function traceChatRowMeasurement(element: HTMLElement): void {
  if (!recording || recordedMarkers >= RECORDED_MARKER_LIMIT) return;
  const before = measuredRows.get(element);
  const nodes = new Map<string, { height: number; width: number }>();
  const changes: { node: string; from: number | undefined; to: number; width: number }[] = [];
  const all = [element, ...element.querySelectorAll<HTMLElement>("*")];
  all.forEach((node, index) => {
    if (!(node instanceof HTMLElement)) return;
    const key = `${index}:${node.tagName}.${node.className}`;
    const box = node.getBoundingClientRect();
    nodes.set(key, { height: box.height, width: box.width });
    const old = before?.epoch === recordingEpoch ? before.nodes.get(key) : undefined;
    if ((!old || Math.abs(old.height - box.height) > 1) && box.height > 0 && changes.length < 35)
      changes.push({ node: key, from: old?.height, to: box.height, width: box.width });
  });
  measuredRows.set(element, { epoch: recordingEpoch, nodes });
  if (changes.length === 0) return;
  const name = "arden:chat-scroll:layout";
  performance.measure(name, {
    start: performance.now(),
    duration: 0,
    detail: {
      row: element.dataset.scrollKey,
      fonts: document.fonts.status,
      phases: [...element.querySelectorAll<HTMLElement>(".board-phase")]
        .slice(0, 6)
        .map((phase) => ({
          id: phase.dataset.turnPhaseId,
          work: {
            owner: phase.dataset.workState,
            loading: phase.dataset.workLoading,
            loaded: phase.dataset.workLoaded,
            needed: phase.dataset.workNeeded,
            failed: phase.dataset.workFailed
          },
          gap: getComputedStyle(phase).rowGap,
          children: [...phase.children].slice(0, 16).map((child) => {
            const box = child.getBoundingClientRect();
            const style = getComputedStyle(child);
            return {
              tag: child.tagName,
              class: child.className,
              id: child.getAttribute("data-id"),
              height: box.height,
              display: style.display,
              hidden: child.hasAttribute("hidden"),
              marginStart: style.marginBlockStart,
              marginEnd: style.marginBlockEnd
            };
          })
        })),
      changes
    }
  });
  performance.clearMeasures(name);
  recordedMarkers += 1;
}
