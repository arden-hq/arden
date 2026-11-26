import { useInitialRead } from "@/lib/data/useInitialRead";
import { refreshWhenStale } from "@/lib/dom/focusRefresh";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { mergeRunQuestion } from "@/domain/run/runQuestion";
import { useCallback, useMemo } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { RefreshQueue } from "@/lib/data/refreshQueue";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import {
  QUESTION_PART,
  RUN_PAGE,
  RUN_QUESTION_FILTER,
  RUN_TASK_BINDING,
  type RunQuestionListOptions,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import { fetchQuestions } from "@/api/questions";
import { waitForServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { expectedFocusOutcome } from "@/domain/chat/continuity";
import type {
  FocusChoice,
  ResolveFocusChoiceInput
} from "@arden-hq/protocol/sessions/focus-choices";
import { readStored, writeStored } from "@/lib/data/storage";
import { isRecord } from "@arden-hq/std/json";
import { RUN_QUESTION_STATUS } from "@/lib/protocolValues/runs";

const OWN_FOCUS_OUTCOMES_KEY = "arden.desktop.ownFocusOutcomes.v1";

interface QuestionScope {
  readonly ids: readonly string[];
  readonly records: ReadonlyMap<string, RunQuestion>;
  readonly phase: "loading" | "ready" | "error";
}
export interface ComposerAnswer {
  readonly sessionId: string;
  readonly questionId: string;
  readonly picked: ReadonlySet<string>;
}
interface QuestionsState {
  readonly ownFocusOutcomes: ReadonlyMap<string, string>;
  readonly records: ReadonlyMap<string, RunQuestion>;
  readonly busy: ReadonlySet<string>;
  readonly drafts: ReadonlyMap<string, string>;
  readonly scopes: ReadonlyMap<string, QuestionScope>;
  readonly answering: ComposerAnswer | null;
}
export const useQuestionStore = create<QuestionsState>(() => ({
  ownFocusOutcomes: loadOwnFocusOutcomes(),
  records: new Map(),
  busy: new Set(),
  drafts: new Map(),
  scopes: new Map(),
  answering: null
}));
const active = new Map<
  string,
  {
    options: RunQuestionListOptions;
    watchers: number;
    generation: number;
    controller: AbortController;
    stop: () => void;
  }
>();
const refreshes = new RefreshQueue<object>();
const empty: readonly RunQuestion[] = [];
function ingest(questions: readonly RunQuestion[]): void {
  useQuestionStore.setState((state) => {
    const records = new Map(state.records);
    const drafts = new Map(state.drafts);
    for (const question of questions) {
      const held = records.get(question.question_id);
      records.set(question.question_id, replaceEqualDeep(held, mergeRunQuestion(held, question)));
      if (question.status !== RUN_QUESTION_STATUS.open) drafts.delete(question.question_id);
    }
    const answering =
      state.answering !== null &&
      questions.some(
        (question) =>
          question.question_id === state.answering?.questionId &&
          question.status !== RUN_QUESTION_STATUS.open
      )
        ? null
        : state.answering;
    return { drafts, records, answering };
  });
}

export function publishExact(question: RunQuestion): void {
  ingest([question]);
  useQuestionStore.setState((state) => {
    let scopes: Map<string, QuestionScope> | null = null;
    for (const [key, scope] of state.scopes) {
      const own = scope.records.get(question.question_id);
      if (!own) continue;
      scopes ??= new Map(state.scopes);
      scopes.set(key, {
        ...scope,
        records: new Map(scope.records).set(question.question_id, mergeRunQuestion(own, question))
      });
    }
    return scopes === null ? {} : { scopes };
  });
}

function loadOwnFocusOutcomes(): ReadonlyMap<string, string> {
  return (
    readStored(OWN_FOCUS_OUTCOMES_KEY, (value) => {
      if (!isRecord(value)) return undefined;
      const outcomes = new Map<string, string>();
      for (const [clientId, outcome] of Object.entries(value)) {
        if (typeof outcome !== "string") return undefined;
        outcomes.set(clientId, outcome);
      }
      return outcomes;
    }) ?? new Map()
  );
}

export function rememberOwnFocusChoice(input: {
  readonly question: RunQuestion;
  readonly choice: FocusChoice;
  readonly decision: ResolveFocusChoiceInput["decision"];
  readonly clientId: string;
}): void {
  useQuestionStore.setState((state) => {
    if (state.ownFocusOutcomes.has(input.clientId)) return state;
    const ownFocusOutcomes = new Map(state.ownFocusOutcomes).set(
      input.clientId,
      expectedFocusOutcome(input)
    );
    writeStored(OWN_FOCUS_OUTCOMES_KEY, Object.fromEntries(ownFocusOutcomes));
    return { ownFocusOutcomes };
  });
}

export function answerInComposer(answer: ComposerAnswer | null): void {
  useQuestionStore.setState({ answering: answer });
}

export function setQuestionDraft(questionId: string, draft: string): void {
  useQuestionStore.setState((state) => {
    const drafts = new Map(state.drafts);
    if (draft.length === 0) drafts.delete(questionId);
    else drafts.set(questionId, draft);
    return { drafts };
  });
}

async function loadScope(key: string): Promise<void> {
  const scope = active.get(key);
  if (!scope) return;
  const generation = scope.generation;
  const current = () => {
    scope.controller.signal.throwIfAborted();
    return active.get(key) === scope && scope.generation === generation;
  };
  while (current()) {
    try {
      const questions: RunQuestion[] = [];
      let cursor: string | undefined;
      do {
        const page = await fetchQuestions(scope.options, cursor, {
          signal: scope.controller.signal
        });
        questions.push(...page.questions);
        cursor = page.nextCursor;
      } while (cursor && current());
      if (!current()) return;
      ingest(questions);
      useQuestionStore.setState((state) => ({
        scopes: new Map(state.scopes).set(key, {
          ids: questions.map((question) => question.question_id),
          records: scopeRecords(state.scopes.get(key)?.records, questions),
          phase: "ready"
        })
      }));
      return;
    } catch {
      if (!current()) return;
      if (serviceNotReady()) {
        try {
          await waitForServiceReady({ signal: scope.controller.signal });
          continue;
        } catch {
          if (!current()) return;
        }
      }
      useQuestionStore.setState((state) => ({
        scopes: new Map(state.scopes).set(key, {
          ids: state.scopes.get(key)?.ids ?? [],
          records: state.scopes.get(key)?.records ?? new Map(),
          phase: "error"
        })
      }));
      return;
    }
  }
}

function scopeRecords(
  held: ReadonlyMap<string, RunQuestion> | undefined,
  questions: readonly RunQuestion[]
): ReadonlyMap<string, RunQuestion> {
  const records = new Map<string, RunQuestion>();
  for (const question of questions) {
    const before = held?.get(question.question_id);
    const regressed =
      before !== undefined &&
      before.continuity.kind === QUESTION_PART.present &&
      question.continuity.kind === QUESTION_PART.present &&
      question.continuity.revision < before.continuity.revision;
    records.set(
      question.question_id,
      regressed ? before : replaceEqualDeep(before, mergeRunQuestion(before, question))
    );
  }
  return records;
}

function sameContinuity(left: RunQuestion, right: RunQuestion): boolean {
  if (left.continuity.kind !== right.continuity.kind) return false;
  return (
    left.continuity.kind === QUESTION_PART.none ||
    (right.continuity.kind === QUESTION_PART.present &&
      left.continuity.revision === right.continuity.revision)
  );
}

export function scopeOwned(mirror: RunQuestion | undefined, own: RunQuestion): RunQuestion {
  if (!mirror || !sameContinuity(mirror, own)) return own;
  return mergeRunQuestion(mirror, own);
}

function readScope(key: string, invalidate = false): Promise<void> {
  const scope = active.get(key);
  if (!scope) return Promise.resolve();
  if (invalidate) {
    scope.generation += 1;
    useQuestionStore.setState((state) => ({
      scopes: new Map(state.scopes).set(key, {
        ids: state.scopes.get(key)?.ids ?? [],
        records: state.scopes.get(key)?.records ?? new Map(),
        phase: "loading"
      })
    }));
  }
  return invalidate
    ? refreshes.invalidate(scope, () => loadScope(key))
    : refreshes.read(scope, () => loadScope(key));
}

function refreshScope(key: string, invalidate = false): Promise<void> {
  const scope = active.get(key);
  return readScope(key, invalidate).catch((cause: unknown) => {
    if (!scope?.controller.signal.aborted) throw cause;
  });
}

export async function refreshQuestions(change?: {
  session_id: string | null;
  item_id: string | null;
  space_ids: readonly string[] | null;
}): Promise<void> {
  await Promise.all(
    [...active]
      .filter(([, scope]) => {
        if (!change) return true;
        const filter = scope.options.filter;
        switch (filter.kind) {
          case RUN_QUESTION_FILTER.space:
            return change.space_ids === null || change.space_ids.includes(filter.space_id);
          case RUN_QUESTION_FILTER.task:
            return (
              filter.item_id === change.item_id ||
              [...useQuestionStore.getState().records.values()].some(
                (question) =>
                  question.context.task.kind === RUN_TASK_BINDING.task &&
                  question.context.task.item_id === filter.item_id &&
                  question.session_id === change.session_id
              )
            );
          case RUN_QUESTION_FILTER.session:
            return filter.session_id === change.session_id || change.item_id != null;
          case RUN_QUESTION_FILTER.all:
            return true;
        }
      })
      .map(([key]) => refreshScope(key, true))
  );
}

const scopeKey = (options: RunQuestionListOptions): string =>
  JSON.stringify([options.filter, options.state]);

export function useQuestionScopeRecords(
  options: RunQuestionListOptions | null
): readonly RunQuestion[] {
  return useScopeQuestions(options === null ? null : scopeKey(options));
}

function useScopeQuestions(key: string | null): readonly RunQuestion[] {
  return useQuestionStore(
    useShallow((state) => {
      const scope = key === null ? undefined : state.scopes.get(key);
      return scope
        ? scope.ids.flatMap((id) => {
            const own = scope.records.get(id);
            return own ? [scopeOwned(state.records.get(id), own)] : [];
          })
        : empty;
    })
  );
}

interface QuestionScopeView {
  readonly questions: readonly RunQuestion[];
  readonly phase: QuestionScope["phase"];
  readonly initialRead: boolean;
  readonly retry: () => void;
}

export function useQuestionScope(options: RunQuestionListOptions): QuestionScopeView {
  const key = scopeKey(options);
  const phase = useQuestionStore((state) => state.scopes.get(key)?.phase ?? "loading");
  const questions = useScopeQuestions(key);
  const filter = options.filter;
  const state = options.state;
  useSubscription(() => {
    const found = active.get(key);
    if (found) found.watchers += 1;
    else {
      const refresh = refreshWhenStale(
        () => {
          void refreshScope(key, true);
        },
        { staleMs: 25_000 }
      );
      const stopPoll = startVisiblePoll({ run: refresh, everyMs: 30_000, runNow: false });
      window.addEventListener("focus", refresh);
      active.set(key, {
        options: { filter, state, page: { kind: RUN_PAGE.first } },
        watchers: 1,
        generation: 0,
        controller: new AbortController(),
        stop: () => {
          stopPoll();
          window.removeEventListener("focus", refresh);
        }
      });
    }
    return () => {
      const current = active.get(key);
      if (current && --current.watchers === 0) {
        current.stop();
        current.controller.abort();
        active.delete(key);
      }
    };
  }, [key]);
  const readVisit = useCallback(() => readScope(key, true), [key]);
  const initialRead = useInitialRead(key, readVisit);
  return useMemo(
    () => ({
      questions,
      phase,
      initialRead,
      retry: () => void refreshScope(key)
    }),
    [phase, questions, key, initialRead]
  );
}
