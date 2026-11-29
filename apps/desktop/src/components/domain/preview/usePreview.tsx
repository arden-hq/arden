import { useId, useMemo, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { formatBytes } from "@arden-hq/std/count";
import { markdownWords } from "@arden-hq/protocol/chat";
import { nameText, spaceIdOf } from "@arden-hq/protocol/sessions";
import { TASK_BODY, TASK_SPACE, workRoutes } from "@arden-hq/protocol/spaces/work";
import { cutText } from "@arden-hq/std/text";
import { fetchSpaceDetail } from "@/actions/spaces/records";
import { resolveSessionRef } from "@/actions/session-roster";
import { fetchBinary, isApiStatus } from "@/api/core";
import { readMemoryArtifactDetail } from "@/api/memoryArtifacts";
import { summaryTextOf } from "@/api/sessions";
import { fetchWorkPage } from "@/api/spaces";
import type { SessionListItem } from "@/api/types";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { PreviewCard, type PreviewCitation, type PreviewPhase } from "./PreviewCard";
import { opensBeforeRead, previewKey, type PreviewKind, type PreviewTarget } from "./previewTarget";
import { automationScheduleLabel } from "@/domain/automation/automationLabels";
import { chatSpaceName } from "@/domain/chat/chatPlace";
import { isAgentSession } from "@/domain/chat/sessionPresentation";
import { attachmentTextFormat } from "@/domain/work/attachmentFormat";
import { STATE_LABEL, stateOf } from "@/domain/work/workState";
import { useMergedRef } from "@/hooks/useMergedRef";
import { useTruncatedWithin } from "@/hooks/useTruncated";
import { formatRelativePastAgo } from "@/lib/format/format";
import { HOLD, MOTION } from "@/lib/motion/tokens";
import { useEventListener } from "@/lib/react/useEventListener";
import { useMirror } from "@/lib/react/useMirror";
import { useOnMount } from "@/lib/react/useOnMount";
import { useTimerSlot } from "@/lib/react/useTimeout";
import { getState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { sessionById, sessionByRef } from "@/stores/session-sets";
import { spaceIdForTarget, taskItemIdOf, taskOf } from "@/actions/linkRecords";

export type PreviewData =
  | { readonly kind: "agent"; readonly session: SessionListItem }
  | {
      readonly kind: "object";
      readonly title: string;
      readonly meta: string | undefined;
      readonly body: string | undefined;
      readonly space?: { readonly key: string; readonly title: string } | undefined;
      readonly where: string | undefined;
      readonly source?: string | undefined;
    };

class PreviewMissing extends Error {}
type PreviewResult = PreviewData | undefined;

interface CacheEntry {
  readonly at: number;
  readonly promise: Promise<PreviewResult>;
  settled?: { readonly result: PreviewResult };
  version?: string | undefined;
}

const TTL_MS = 60_000;
const BODY_CHARS = 280;
const FILE_HEAD_BYTES = 2_000;
const FILE_READ_MAX_BYTES = 64_000;
const lastActiveDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const cache = new Map<string, CacheEntry>();

const SHOW_DELAY_MS = MOTION.tooltipDelay * 1_000;
const INTENT_MS = HOLD.beat * 1_000;
const HIDE_DELAY_MS = HOLD.beat * 1_000;
const WARM_MS = HOLD.grace * 1_000;
let warmUntil = 0;
let activePeek: { readonly replace: () => void } | null = null;

const titleKey = (text: string) => markdownWords(text).toLowerCase();
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const memoryStamp = () => String(getState().memoryVaultVersion);

function withoutTitleLine(markdown: string, title: string | undefined): string {
  if (title === undefined) return markdown;
  const wanted = titleKey(title);
  if (wanted === "") return markdown;
  const lines = markdown.split("\n");
  const first = lines.findIndex((line) => line.trim() !== "");
  if (first < 0 || titleKey(lines[first] ?? "") !== wanted) return markdown;
  return lines.slice(first + 1).join("\n");
}

function plain(
  markdown: string | null | undefined,
  title?: string,
  max = BODY_CHARS
): string | undefined {
  if (!markdown) return undefined;
  const text = markdownWords(withoutTitleLine(markdown, title));
  return text === "" ? undefined : cutText(text, max);
}

function spaceOf(
  key: string | null | undefined,
  chatTitle?: string | null
): { key: string; title: string } | undefined {
  if (!key) return undefined;
  const space = getState().spaces.overview?.spaces.find((entry) => entry.key === key);
  if (space === undefined) return undefined;
  const title = chatTitle === undefined ? space.title : chatSpaceName(chatTitle, space.title);
  return title === null ? undefined : { key, title };
}

function missingOn404(error: unknown): never {
  throw isApiStatus(error, 404) ? new PreviewMissing() : error;
}

function fresh(target: PreviewTarget): CacheEntry | undefined {
  const hit = cache.get(previewKey(target));
  if (hit === undefined || Date.now() - hit.at >= TTL_MS) return undefined;
  if (
    target.kind === "memory" &&
    hit.settled &&
    (hit.version === undefined || hit.version !== memoryStamp())
  )
    return undefined;
  return hit;
}

async function readPreview(target: PreviewTarget): Promise<PreviewResult> {
  switch (target.kind) {
    case "session": {
      const { sessions } = getState();
      const known = sessionByRef(sessions, target.ref) ?? sessionById(sessions, target.ref);
      const session =
        known !== undefined && summaryTextOf(known) !== undefined && !isAgentSession(known)
          ? known
          : await resolveSessionRef(target.ref);
      if (session === null) throw new PreviewMissing();
      if (isAgentSession(session)) return { kind: "agent", session };
      return {
        kind: "object",
        title: nameText(session.name)?.trim() || "Untitled chat",
        meta: undefined,
        body: plain(summaryTextOf(session), nameText(session.name)?.trim()),
        space: spaceOf(spaceIdOf(session.space), nameText(session.name)),
        where: lastActiveDay.format(new Date(session.last_activity))
      };
    }
    case "task": {
      const task = await taskOf(target.task);
      if (task === undefined) throw new PreviewMissing();
      return {
        kind: "object",
        title: task.text,
        meta: `${STATE_LABEL[stateOf(task)]}, ${formatRelativePastAgo(task.updated_at)}`,
        body: plain(task.body.kind === TASK_BODY.detailed ? task.body.text : undefined, task.text),
        space: spaceOf(task.space.kind === TASK_SPACE.space ? task.space.space_id : null),
        where: undefined
      };
    }
    case "task_file": {
      const itemId = await taskItemIdOf(target.task);
      if (itemId === undefined) throw new PreviewMissing();
      const { page } = await fetchWorkPage({ limit: 1, targetItemId: itemId });
      const file = page.attachments.find((entry) => entry.attachment_id === target.attachmentId);
      if (file === undefined) throw new PreviewMissing();
      if (attachmentTextFormat(file) === undefined) return undefined;
      const head =
        file.size > FILE_READ_MAX_BYTES
          ? undefined
          : await (
              await fetchBinary(workRoutes.attachment(file.attachment_id))
            )
              .slice(0, FILE_HEAD_BYTES)
              .text();
      const task = page.items.find((item) => item.item_id === itemId);
      return {
        kind: "object",
        title: file.name,
        meta: `${formatBytes(file.size)}, saved ${formatRelativePastAgo(file.created_at)}`,
        body: plain(head, file.name),
        where: task?.text
      };
    }
    case "space": {
      const key = await spaceIdForTarget(target.space);
      if (key === undefined) throw new PreviewMissing();
      const held = () => getState().spaces.detailByKey[key];
      if (held() === undefined) await fetchSpaceDetail(key);
      const detail = held();
      if (detail === undefined) throw new Error("The Space did not load.");
      const open = detail.work.work_items.filter((task) => task.status === "open").length;
      return {
        kind: "object",
        title: detail.title,
        meta: undefined,
        body: undefined,
        where: `${count(open, "open Task", "open Tasks")}, ${count(detail.sessions.length, "chat", "chats")}`
      };
    }
    case "automation": {
      if (automationsRemote.get() === null) await automationsRemote.read();
      const automation = automationsRemote
        .get()
        ?.find((candidate) => candidate.automation_ref === target.ref);
      if (automation === undefined) throw new PreviewMissing();
      return {
        kind: "object",
        title: automation.name,
        meta: automation.enabled ? automationScheduleLabel(automation) : "Paused",
        body:
          plain(
            automation.last_result.kind === "text" ? automation.last_result.text : undefined,
            automation.name
          ) ??
          plain(
            automation.description.kind === "none" ? undefined : automation.description.text,
            automation.name
          ),
        where:
          automation.last_run.kind === "ran"
            ? `Last ran ${formatRelativePastAgo(automation.last_run.at)}`
            : undefined
      };
    }
    case "memory": {
      const { artifact } = await readMemoryArtifactDetail(target.path).catch(missingOn404);
      return {
        kind: "object",
        title: artifact.title,
        meta: artifact.updatedAt
          ? `Edited ${formatRelativePastAgo(artifact.updatedAt)}`
          : undefined,
        body: plain(artifact.content, artifact.title, 360),
        where: target.path,
        source: artifact.content ?? undefined
      };
    }
  }
}

function loadPreview(target: PreviewTarget): Promise<PreviewResult> {
  const key = previewKey(target);
  const hit = fresh(target);
  if (hit) return hit.promise;
  const now = Date.now();
  for (const [stale, entry] of cache) if (now - entry.at >= TTL_MS) cache.delete(stale);
  const entry: CacheEntry = { at: now, promise: readPreview(target) };
  cache.set(key, entry);
  entry.promise.then(
    (result) => {
      if (result?.kind === "agent") cache.delete(key);
      else {
        entry.settled = { result };
        if (target.kind === "memory") entry.version = memoryStamp();
      }
    },
    () => cache.delete(key)
  );
  return entry.promise;
}

function useHoverPeek(onStart: () => void) {
  const showTimer = useTimerSlot();
  const startTimer = useTimerSlot();
  const hideTimer = useTimerSlot();
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const [leaveInstantly, setLeaveInstantly] = useState(false);
  const openRef = useRef(false);
  const self = useRef({
    replace: () => {
      cancelShow();
      cancelHide();
      openRef.current = false;
      setLeaveInstantly(true);
      setOpen(false);
    }
  });

  const cancelHide = hideTimer.cancel;
  const cancelShow = () => {
    showTimer.cancel();
    startTimer.cancel();
  };
  const reveal = (skipEntrance: boolean) => {
    showTimer.cancel();
    if (activePeek !== null && activePeek !== self.current) activePeek.replace();
    activePeek = self.current;
    openRef.current = true;
    setInstant(skipEntrance);
    setLeaveInstantly(false);
    setOpen(true);
  };
  const release = () => {
    if (activePeek === self.current) activePeek = null;
  };
  const conceal = () => {
    if (openRef.current) warmUntil = performance.now() + WARM_MS;
    openRef.current = false;
    release();
    setOpen(false);
  };
  const show = ({ now = false }: { readonly now?: boolean } = {}) => {
    cancelHide();
    if (openRef.current || showTimer.pending()) return;
    const replacing = activePeek !== null && activePeek !== self.current;
    const warm = replacing || performance.now() < warmUntil;
    if (now || warm) {
      onStart();
      reveal(warm);
      return;
    }
    startTimer.start(INTENT_MS, onStart);
    showTimer.start(SHOW_DELAY_MS, () => reveal(false));
  };
  const scheduleHide = () => {
    cancelShow();
    cancelHide();
    hideTimer.start(HIDE_DELAY_MS, conceal);
  };
  const close = () => {
    cancelShow();
    cancelHide();
    conceal();
  };
  const dismiss = () => {
    cancelShow();
    cancelHide();
    openRef.current = false;
    release();
    setOpen(false);
  };

  useOnMount(() => () => release());

  return { open, instant, leaveInstantly, show, scheduleHide, cancelHide, close, dismiss };
}

interface PreviewOptions {
  readonly label: ReactNode;
  readonly revealTruncatedLabel?: boolean;
  readonly side?: "block" | "inline";
  readonly warm?: () => void;
  readonly citations?: readonly PreviewCitation[];
}

interface TriggerProps {
  readonly ref: (element: HTMLElement | null) => void;
  readonly "aria-describedby": string | undefined;
  readonly "data-preview": PreviewKind | undefined;
  readonly onMouseEnter: () => void;
  readonly onMouseLeave: () => void;
  readonly onFocus: (event: FocusEvent<HTMLElement>) => void;
  readonly onBlur: (event: FocusEvent<HTMLElement>) => void;
  readonly onPointerDown: () => void;
  readonly onClickCapture: () => void;
}

interface Preview {
  readonly triggerProps: TriggerProps | Pick<TriggerProps, "ref"> | Record<string, never>;
  readonly card: ReactNode;
}

export function usePreview(target: PreviewTarget | undefined, options: PreviewOptions): Preview {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [labelRef, wholeLabel] = useTruncatedWithin<HTMLElement>(options.label);
  const triggerRef = useMergedRef(setElement, options.revealTruncatedLabel ? labelRef : undefined);
  const anchor = useMemo(() => ({ current: element }), [element]);
  const id = useId();
  const generation = useRef(0);
  const [phase, setPhase] = useState<PreviewPhase>({ kind: "loading" });
  const settle = (result: PreviewResult) =>
    setPhase(result === undefined ? { kind: "none" } : { kind: "ready", data: result });
  const hover = useHoverPeek(() => {
    options.warm?.();
    if (target === undefined) return;
    const gen = ++generation.current;
    const cached = fresh(target)?.settled;
    if (cached !== undefined) {
      settle(cached.result);
      return;
    }
    setPhase({ kind: "loading" });
    loadPreview(target).then(
      (result) => generation.current === gen && settle(result),
      (error: unknown) =>
        generation.current === gen &&
        setPhase({ kind: error instanceof PreviewMissing ? "missing" : "error" })
    );
  });
  const previewable =
    target !== undefined &&
    phase.kind !== "none" &&
    (phase.kind !== "loading" || opensBeforeRead(target.kind));
  const labelHint = options.revealTruncatedLabel === true && wholeLabel !== null;
  const open = hover.open && (previewable || labelHint);
  const nothing = hover.open && phase.kind === "none" && !labelHint;
  useMirror(
    nothing,
    (empty) => {
      if (empty) hover.dismiss();
    },
    { restartOn: [hover] }
  );
  useEventListener(
    document,
    "keydown",
    (event) => {
      if (event.key === "Escape") hover.close();
    },
    { enabled: open }
  );
  if (target === undefined && !options.revealTruncatedLabel)
    return { triggerProps: {}, card: null };
  if (target === undefined && !labelHint) return { triggerProps: { ref: triggerRef }, card: null };
  const triggerProps: TriggerProps = {
    ref: triggerRef,
    "aria-describedby": open ? id : undefined,
    "data-preview": target?.kind,
    onMouseEnter: () => hover.show(),
    onMouseLeave: hover.scheduleHide,
    onFocus: (event) => {
      if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible"))
        hover.show({ now: true });
    },
    onBlur: (event) => {
      if (
        !(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
      )
        hover.scheduleHide();
    },
    onPointerDown: hover.close,
    onClickCapture: hover.close
  };
  const card = (
    <AnchoredPopover
      open={open}
      onClose={hover.close}
      anchor={anchor}
      id={id}
      role="tooltip"
      side={options.side ?? "block"}
      instant={hover.instant}
      leaveInstantly={hover.leaveInstantly}
      passive
      className="w-80 max-w-[min(20rem,calc(100vw-1.5rem))]"
      closeOnScroll
      onMouseEnter={hover.cancelHide}
      onMouseLeave={hover.scheduleHide}
    >
      <div className="grid grid-cols-[minmax(0,1fr)] gap-2" data-preview-phase={phase.kind}>
        {open && previewable && target !== undefined && (
          <PreviewCard
            kind={target.kind}
            label={options.label}
            phase={phase}
            citations={options.citations}
          />
        )}
        {open && labelHint && (
          <p className="my-0 text-muted type-meta [overflow-wrap:anywhere]">{wholeLabel}</p>
        )}
      </div>
    </AnchoredPopover>
  );
  return { triggerProps, card };
}
