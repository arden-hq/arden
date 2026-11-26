import { QUESTION_PART, RUN_TASK_BINDING } from "@arden-hq/protocol/runs";
import { useState } from "react";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { useMirror } from "@/lib/react/useMirror";
import { settledQuestionDrawn, type RunQuestion as Question } from "@arden-hq/protocol/runs";
import type { WorkState } from "@/domain/work/workState";
import { askedOrder, timerTook } from "@/domain/run/answeredStretches";
import { turnAt, type TurnStart } from "@/domain/chat/proposalPlacement";
import type { ScrollEngine, ScrollInset } from "@/lib/dom/scrollEngineTypes";
import { after, afterFrames } from "@/lib/dom/schedule";
import { compareOptionalIndex } from "@/lib/compareOptionalIndex";
import { RUN_ORIGIN_KIND, RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";

export interface ChatBlock {
  readonly key: string;
  readonly selector: string;
  readonly state: WorkState;
  readonly turnId: string | null;
  readonly docked?: true;
}

export interface ChatLandingTarget extends ChatBlock {
  readonly segmentIndex: number | null;
}

export interface LoadedTurns {
  readonly turns: ReadonlySet<string>;
  readonly requests: ReadonlySet<string>;
}
export function loadedTurns(
  order: readonly string[],
  messages: ReadonlyMap<string, { readonly turnId?: string | null | undefined }>
): LoadedTurns {
  const turns = new Set<string>();
  const requests = new Set<string>();
  for (const id of order) {
    requests.add(id);
    const turnId = messages.get(id)?.turnId;
    if (turnId) turns.add(turnId);
  }
  return { turns, requests };
}

function turnLoaded(loaded: LoadedTurns, turnKey: string, viaRequest: boolean): boolean {
  return loaded.turns.has(turnKey) || (viaRequest && loaded.requests.has(turnKey));
}

function taskQuestionsDrawn(questions: readonly Question[]): Question[] {
  return questions
    .filter(
      (question) =>
        question.status === RUN_QUESTION_STATUS.open ||
        settledQuestionDrawn(question) ||
        timerTook(question)
    )
    .sort(askedOrder);
}

export const DRAWN_PLACE_KIND = { head: "head", segment: "segment" } as const;

export type DrawnPlace =
  | { readonly kind: typeof DRAWN_PLACE_KIND.segment; readonly turnKey: string }
  | { readonly kind: typeof DRAWN_PLACE_KIND.head };

export interface DrawnQuestion {
  readonly question: Question;
  readonly place: DrawnPlace;
  readonly foreign: boolean;
  readonly viaRequest: boolean;
}

export function drawnQuestions({
  sessionId,
  questions: supplied,
  loaded,
  turns,
  settledSeenThrough,
  seenOpen
}: {
  sessionId: string;
  questions: readonly Question[];
  loaded: LoadedTurns;
  turns: readonly TurnStart[];
  settledSeenThrough?: number | null | undefined;
  seenOpen: ReadonlySet<string>;
}): DrawnQuestion[] {
  const questions = [...supplied].sort(askedOrder);
  const asks: DrawnQuestion[] = [];
  const news = (question: Question) => {
    if (settledSeenThrough === undefined || question.status === RUN_QUESTION_STATUS.open)
      return true;
    if (question.status === RUN_QUESTION_STATUS.resolved) return seenOpen.has(question.question_id);
    return (
      settledSeenThrough !== null &&
      question.continuity.kind === QUESTION_PART.present &&
      question.continuity.revision > settledSeenThrough
    );
  };
  const inTime = (question: Question, foreign: boolean, destinedHere: boolean) => {
    if (!destinedHere && !news(question)) return;
    const turnKey = turnAt(turns, question.created_at);
    asks.push({
      question,
      place: turnKey === undefined ? { kind: "head" } : { kind: "segment", turnKey },
      viaRequest: false,
      foreign
    });
  };
  for (const question of taskQuestionsDrawn(
    questions.filter((question) => question.context.task.kind === RUN_TASK_BINDING.task)
  )) {
    if (question.session_id !== sessionId)
      inTime(question, true, question.destination_session_id === sessionId);
    else if (turnLoaded(loaded, question.turn_id, false))
      asks.push({
        question,
        place: { kind: "segment", turnKey: question.turn_id },
        viaRequest: false,
        foreign: false
      });
    else if (question.status === RUN_QUESTION_STATUS.open) inTime(question, false, false);
  }
  for (const question of questions) {
    if (question.context.task.kind === RUN_TASK_BINDING.task) continue;
    const own = question.session_id === sessionId;
    const origin = question.context.origin;
    const viaOrigin =
      !own && origin.kind === RUN_ORIGIN_KIND.chat && origin.session_id === sessionId;
    if (!own && !viaOrigin) {
      inTime(question, true, question.destination_session_id === sessionId);
      continue;
    }
    const turnKey = own ? question.turn_id : (origin as { turn_id: string }).turn_id;
    if (turnLoaded(loaded, turnKey, !own))
      asks.push({
        question,
        place: { kind: "segment", turnKey },
        viaRequest: !own,
        foreign: false
      });
    else if (!own || question.status === RUN_QUESTION_STATUS.open) inTime(question, false, false);
  }
  return asks.sort((left, right) => askedOrder(left.question, right.question));
}

export function asksUnderTurn(
  drawn: readonly DrawnQuestion[],
  turnId: string,
  userId: string | null
): DrawnQuestion[] {
  return drawn.filter(
    (item) =>
      item.place.kind === DRAWN_PLACE_KIND.segment &&
      (item.place.turnKey === turnId ||
        (item.viaRequest && userId !== null && item.place.turnKey === userId))
  );
}

export function asksAtHead(drawn: readonly DrawnQuestion[]): DrawnQuestion[] {
  return drawn.filter((item) => item.place.kind === DRAWN_PLACE_KIND.head);
}

export function chatBlocks({
  questions,
  drawn
}: {
  questions: readonly Question[];
  drawn: readonly DrawnQuestion[];
}): ChatBlock[] {
  const placed = new Set(drawn.map((item) => item.question.question_id));
  return questions.flatMap((question): ChatBlock[] =>
    question.status === RUN_QUESTION_STATUS.open && placed.has(question.question_id)
      ? [
          {
            key: question.question_id,
            selector: `.ask-dock [data-question-id="${question.question_id}"]`,
            state: "needs_you",
            turnId: null,
            docked: true
          }
        ]
      : []
  );
}

export function turnsHostingBlocks(drawn: readonly DrawnQuestion[]): ReadonlySet<string> {
  const turns = new Set<string>();
  for (const item of drawn)
    if (item.place.kind === DRAWN_PLACE_KIND.segment) turns.add(item.place.turnKey);
  return turns;
}

export function placeChatBlocks(
  blocks: readonly ChatBlock[],
  segmentIndexByTurn: ReadonlyMap<string, number>
): ChatLandingTarget[] {
  return blocks
    .flatMap((block): ChatLandingTarget[] => {
      if (block.turnId === null) return [{ ...block, segmentIndex: null }];
      const segmentIndex = segmentIndexByTurn.get(block.turnId);
      return segmentIndex === undefined ? [] : [{ ...block, segmentIndex }];
    })
    .sort((left, right) => compareOptionalIndex(left.segmentIndex, right.segmentIndex));
}

export interface ChatTranscript {
  targets: readonly ChatLandingTarget[];
  scrollRef: { current: HTMLElement | null };
  engine: ScrollEngine;
  indexForMessage: (messageId: string) => number | undefined;
  keyAt: (index: number) => string | undefined;
}

let transcript: { readonly current: ChatTranscript } | null = null;
const readers = new Set<() => void>();

function announce(): void {
  for (const reader of readers) reader();
}

function subscribeChatLanding(reader: () => void): () => void {
  readers.add(reader);
  return () => {
    readers.delete(reader);
  };
}

function setPublished(box: { current: ChatTranscript }, source: ChatTranscript): void {
  box.current = source;
}

export function usePublishChatLanding(source: ChatTranscript): void {
  const [current] = useState<{ current: ChatTranscript }>(() => ({ current: source }));
  setPublished(current, source);
  const engine = source.engine;
  useAfterLayout(() => {
    transcript = current;
    engine.attachInset(inset);
    announce();
    return () => {
      engine.attachInset(undefined);
      if (transcript === current) {
        transcript = null;
        announce();
      }
    };
  }, [engine, current]);
  const said = source.targets
    .map((target) => `${target.key}:${target.state}:${target.segmentIndex}`)
    .join("\n");
  useMirror(said, announce);
}

function drawn(target: ChatLandingTarget): HTMLElement | null {
  const element =
    transcript?.current.scrollRef.current?.querySelector<HTMLElement>(target.selector) ?? null;
  return element;
}

function revealForLanding(find: (content: HTMLElement) => Element | Range | undefined) {
  return (content: HTMLElement): Element | Range | undefined => {
    const target = find(content);
    if (!target) return undefined;
    const node = target instanceof Range ? target.commonAncestorContainer : target;
    const element = node instanceof HTMLElement ? node : node.parentElement;
    return element?.closest("[hidden]") ? undefined : target;
  };
}

let inset: ScrollInset | undefined;

export function bindChatInset(next: ScrollInset): () => void {
  inset = next;
  next.apply();
  transcript?.current.engine.attachInset(next);
  return () => {
    if (inset !== next) return;
    inset = undefined;
    transcript?.current.engine.attachInset(undefined);
  };
}

export function followChatTail({ motion }: { readonly motion: "instant" | "glide" }): void {
  transcript?.current.engine.follow({ motion });
}

export function landOnChatElement(element: HTMLElement): (() => void) | undefined {
  const source = transcript?.current;
  if (!source?.scrollRef.current?.contains(element)) return undefined;
  return source.engine.land({
    key: element.closest<HTMLElement>("[data-scroll-key]")?.dataset.scrollKey,
    find: revealForLanding(() => (element.isConnected ? element : undefined)),
    align: "center",
    motion: "glide"
  });
}

export function landOnChatMatch({
  messageIds,
  findRange
}: {
  readonly messageIds: readonly string[];
  readonly findRange: (rows: readonly HTMLElement[]) => Range | undefined;
}): (() => void) | undefined {
  const source = transcript?.current;
  if (!source) return undefined;
  const index = messageIds.map(source.indexForMessage).find((index) => index !== undefined);
  const key = index === undefined ? undefined : source.keyAt(index);
  if (key === undefined) return undefined;
  return source.engine.land({
    key,
    align: "center",
    motion: "glide",
    find: revealForLanding((content) => {
      const rows = messageIds.flatMap((id) => {
        const row = content.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
        return row ? [row] : [];
      });
      return findRange(rows);
    })
  });
}

const dockReaders = new Set<(questionId: string) => void>();

export function subscribeDockLanding(reader: (questionId: string) => void): () => void {
  dockReaders.add(reader);
  return () => {
    dockReaders.delete(reader);
  };
}

function landOnDockedQuestion(questionId: string): void {
  for (const reader of dockReaders) reader(questionId);
}

function landOnChatTarget(target: ChatLandingTarget): void {
  if (target.docked) {
    landOnDockedQuestion(target.key);
    return;
  }
  const source = transcript?.current;
  if (!source) return;
  let key: string | undefined;
  if (target.segmentIndex !== null) {
    key = source.keyAt(target.segmentIndex);
    if (key === undefined) return;
  }
  source.engine.land({
    key,
    find: revealForLanding(() => drawn(target) ?? undefined),
    align: "center",
    focus: true,
    motion: "glide"
  });
}

export function landOnChatKey(keys: readonly string[], waitMs = 4_000): void {
  const find = () => {
    for (const key of keys) {
      const target = transcript?.current.targets.find((candidate) => candidate.key === key);
      if (target) return target;
    }
    return undefined;
  };
  let stop = (): void => {};
  const cancelLimit = after(waitMs, () => stop());
  const land = (): void => {
    const target = find();
    if (!target) return;
    cancelLimit();
    stop();
    landOnChatTarget(target);
  };
  const unsubscribe = subscribeChatLanding(land);
  const cancelFrame = afterFrames(1, land);
  stop = () => {
    unsubscribe();
    cancelFrame();
  };
}
