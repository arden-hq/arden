import { countOf } from "@arden-hq/std/count";
import { retryWhenServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { useMemo } from "react";
import { useSubscription } from "@/lib/react/useSubscription";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { fetchLatestQuery } from "@/lib/data/queryClient";
import { replaceEqualDeep } from "@/lib/data/structuralSharing";
import {
  HOME_CHAT,
  PAGE_NEXT,
  TASK_SPACE,
  type SpaceTask,
  type SpaceWorkPage,
  type StopSpaceTaskResponse,
  type TaskChange as TaskEdit
} from "@arden-hq/protocol/spaces/work";
import type { TaskWorkChangedEvent } from "@arden-hq/protocol";
import { isApiStatus } from "@/api/core";
import {
  createSpaceTaskComment,
  fetchWorkPage,
  type WorkQuery,
  stopSpaceTask,
  updateSpaceTask,
  moveTaskToChatApi,
  markTaskResultRead
} from "@/api/spaces";
import { refreshQuestions } from "@/stores/questions";
import { useStore } from "@/stores/index";
import { userErrorText } from "@/lib/format/userErrorText";
import { LOAD_PHASE } from "@/lib/data/loadView";

interface TaskPage {
  readonly page: SpaceWorkPage | null;
  readonly phase: "loading" | "ready" | "error";
}
export type TaskStopState =
  | { readonly phase: "requested" }
  | { readonly phase: "acknowledged" }
  | { readonly phase: "partial"; readonly failed: number }
  | { readonly phase: "conflict" }
  | { readonly phase: "failed"; readonly error: string };

export function stopFailure(after: TaskStopState | undefined): string | null {
  if (after?.phase === "partial")
    return `Stop did not reach ${countOf(after.failed, "run")}. Press Stop again to retry.`;
  if (after?.phase === "conflict") return "The Task changed under Stop. Press Stop again to retry.";
  if (after?.phase === "failed") return `Stop failed: ${after.error}. Press Stop again to retry.`;
  return null;
}
export interface TaskState {
  readonly peekId: string | null;
  readonly peekSeed: SpaceTask | null;
  readonly peekFile: number | null;
  readonly peekShowingRequestsFor: string | null;
  readonly pages: ReadonlyMap<string, TaskPage>;
  readonly tasks: ReadonlyMap<string, SpaceTask>;
  readonly busy: ReadonlySet<string>;
  readonly live: ReadonlyMap<string, TaskWorkChangedEvent>;
  readonly stops: ReadonlyMap<string, TaskStopState>;
}
export const useTaskStore = create<TaskState>(() => ({
  peekId: null,
  peekSeed: null,
  peekFile: null,
  peekShowingRequestsFor: null,
  pages: new Map(),
  tasks: new Map(),
  busy: new Set(),
  live: new Map(),
  stops: new Map()
}));
const scopes = new Map<
  string,
  { readonly id: number; options: WorkQuery; watchers: number; request: number }
>();
let scopeIds = 0;
const nextScopeId = (): number => ++scopeIds;
const resultReads = new Map<string, Promise<void>>();
const versions = new Map<string, number>();
let requestSequence = 0;
const loading: TaskPage = { page: null, phase: "loading" };

function retainedTasks(state: TaskState, pages: TaskState["pages"]): TaskState["tasks"] {
  const retained = new Set(
    [...pages.values()].flatMap((entry) => entry.page?.items.map((item) => item.item_id) ?? [])
  );
  const tasks = new Map([...state.tasks].filter(([id]) => retained.has(id) || state.busy.has(id)));
  for (const id of versions.keys()) if (!tasks.has(id)) versions.delete(id);
  return tasks;
}

function releaseScope(key: string): void {
  useTaskStore.setState((state) => {
    const pages = new Map(state.pages);
    pages.delete(key);
    return { pages, tasks: retainedTasks(state, pages) };
  });
}

export function taskApprovalAt(
  state: Pick<TaskState, "pages">,
  address: { readonly runId: string; readonly toolId: string }
): SpaceWorkPage["approvals"][number] | undefined {
  for (const { page } of state.pages.values())
    for (const approval of page?.approvals ?? [])
      if (approval.run_id === address.runId && approval.tool_call_id === address.toolId)
        return approval;
  return undefined;
}

export function openTaskPeek(
  itemId: string,
  from: SpaceTask | null = null,
  file: number | null = null
): void {
  useStore.getState().setWorkPeek(null);
  useTaskStore.setState({ peekId: itemId, peekSeed: from, peekFile: file });
}
export function closeTaskPeek(): void {
  useTaskStore.setState({
    peekId: null,
    peekSeed: null,
    peekFile: null,
    peekShowingRequestsFor: null
  });
}
export function setPeekShowingRequestsFor(itemId: string | null): void {
  useTaskStore.setState((state) =>
    state.peekShowingRequestsFor === itemId ? state : { peekShowingRequestsFor: itemId }
  );
}
export function clearTaskPeekFile(): void {
  useTaskStore.setState({ peekFile: null });
}

function ingest(tasks: readonly SpaceTask[], sequence: number): void {
  useTaskStore.setState((state) => {
    const records = new Map(state.tasks);
    for (const task of tasks) {
      if ((versions.get(task.item_id) ?? 0) > sequence) continue;
      versions.set(task.item_id, sequence);
      records.set(task.item_id, replaceEqualDeep(records.get(task.item_id), task));
    }
    return { tasks: records };
  });
}

async function loadScope(key: string): Promise<void> {
  const scope = scopes.get(key);
  if (!scope) return;
  const sequence = ++requestSequence;
  scope.request = sequence;
  try {
    const items = new Map<string, SpaceWorkPage["items"][number]>();
    const events = new Map<number, SpaceWorkPage["events"][number]>();
    const comments = new Map<number, SpaceWorkPage["comments"][number]>();
    const attachments = new Map<number, SpaceWorkPage["attachments"][number]>();
    const runs = new Map<string, SpaceWorkPage["runs"][number]>();
    const approvals = new Map<string, SpaceWorkPage["approvals"][number]>();
    const results = new Map<string, SpaceWorkPage["results"][number]>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const { page: part, nextCursor } = await fetchWorkPage(scope.options, cursor);
      if (scopes.get(key) !== scope || scope.request !== sequence) return;
      for (const item of part.items) items.set(item.item_id, item);
      for (const event of part.events) events.set(event.event_id, event);
      for (const comment of part.comments) comments.set(comment.comment_id, comment);
      for (const attachment of part.attachments)
        attachments.set(attachment.attachment_id, attachment);
      for (const run of part.runs) runs.set(run.item_id, run);
      for (const approval of part.approvals)
        approvals.set(JSON.stringify([approval.run_id, approval.tool_call_id]), approval);
      for (const result of part.results) results.set(result.item_id, result);
      cursor = nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error("Task pagination did not advance");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    if (scopes.get(key) !== scope || scope.request !== sequence) return;
    const read: SpaceWorkPage = {
      items: [...items.values()],
      events: [...events.values()],
      comments: [...comments.values()],
      attachments: [...attachments.values()],
      runs: [...runs.values()],
      results: [...results.values()],
      approvals: [...approvals.values()],
      next: { kind: PAGE_NEXT.end }
    };
    const held = useTaskStore.getState().pages.get(key);
    const page = replaceEqualDeep(held?.page, read);
    ingest(page.items, sequence);
    if (held?.page === page && held.phase === LOAD_PHASE.ready) return;
    useTaskStore.setState((state) => {
      const pages = new Map(state.pages).set(key, { page, phase: "ready" as const });
      return { pages, tasks: retainedTasks(state, pages) };
    });
  } catch {
    if (scopes.get(key) !== scope || scope.request !== sequence) return;
    if (serviceNotReady()) {
      retryWhenServiceReady({
        key: `tasks:${key}`,
        retry: () => void refreshScope(key, true),
        failed: () => failPage(key)
      });
      return;
    }
    failPage(key);
  }
}

function failPage(key: string): void {
  if (!scopes.has(key)) return;
  useTaskStore.setState((state) => ({
    pages: new Map(state.pages).set(key, {
      page: state.pages.get(key)?.page ?? null,
      phase: "error"
    })
  }));
}

function refreshScope(key: string, invalidate = false): Promise<void> {
  const scope = scopes.get(key);
  if (!scope) return Promise.resolve();
  return fetchLatestQuery(
    ["task-scope", key, scope.id],
    async () => {
      await loadScope(key);
      return null;
    },
    { invalidate }
  ).then(() => undefined);
}

export type TaskChange = { itemId: string } | { sessionId: string } | { runSessionId: string };
export async function refreshTasks(change?: TaskChange): Promise<void> {
  if (!change) {
    await Promise.all([...scopes.keys()].map((key) => refreshScope(key, true)));
    return;
  }
  if ("runSessionId" in change) {
    await Promise.all(
      [...scopes.keys()]
        .filter((key) => {
          const page = useTaskStore.getState().pages.get(key)?.page;
          return (
            page?.runs.some((run) => run.session_id === change.runSessionId) ||
            page?.approvals.some((approval) => approval.session_id === change.runSessionId)
          );
        })
        .map((key) => refreshScope(key, true))
    );
    return;
  }
  if ("sessionId" in change) {
    await Promise.all(
      [...scopes]
        .filter(([, scope]) => scope.options.sessionId === change.sessionId)
        .map(([key]) => refreshScope(key, true))
    );
    return;
  }
  if (scopes.size === 0) return;
  await fetchLatestQuery(["task-item", change.itemId], async () => {
    const { page } = await fetchWorkPage({ itemId: change.itemId, limit: 1 });
    const task = page.items.find((item) => item.item_id === change.itemId);
    await Promise.all(
      [...scopes]
        .filter(
          ([key, scope]) =>
            scope.options.itemId === change.itemId ||
            (scope.options.spaceId !== undefined &&
              task?.space.kind === TASK_SPACE.space &&
              scope.options.spaceId === task.space.space_id) ||
            useTaskStore
              .getState()
              .pages.get(key)
              ?.page?.items.some((item) => item.item_id === change.itemId) ||
            task?.sources.some(
              (source) => source.kind === "chat" && source.session_id === scope.options.sessionId
            ) ||
            (task?.home_chat.kind === HOME_CHAT.chat &&
              task.home_chat.session_id === scope.options.sessionId)
        )
        .map(([key]) => refreshScope(key, true))
    );
    return null;
  });
}

export function useTaskPage(
  options: { sessionId: string } | { itemId: string } | { spaceId: string | null }
): TaskPage & { retry: () => void } {
  const sessionId = "sessionId" in options ? options.sessionId : undefined;
  const itemId = "itemId" in options ? options.itemId : undefined;
  const spaceId = "spaceId" in options ? (options.spaceId ?? undefined) : undefined;
  const inert = "spaceId" in options && options.spaceId === null;
  const key = JSON.stringify([sessionId ?? null, null, itemId ?? null, spaceId ?? null]);
  const stored = useTaskStore((state) => (inert ? loading : (state.pages.get(key) ?? loading)));
  const items = useTaskStore(
    useShallow(
      (state) => stored.page?.items.map((item) => state.tasks.get(item.item_id) ?? item) ?? []
    )
  );
  useSubscription(() => {
    if (inert) return;
    const scope = scopes.get(key);
    if (scope) scope.watchers += 1;
    else
      scopes.set(key, {
        id: nextScopeId(),
        options: {
          ...(sessionId ? { sessionId } : {}),
          ...(itemId ? { itemId } : {}),
          ...(spaceId ? { spaceId } : {}),
          limit: 100
        },
        watchers: 1,
        request: 0
      });
    void refreshScope(key);
    return () => {
      const current = scopes.get(key);
      if (current && --current.watchers === 0) {
        scopes.delete(key);
        releaseScope(key);
      }
    };
  }, [key, sessionId, itemId, spaceId, inert]);
  return useMemo(
    () => ({
      phase: stored.phase,
      page: stored.page ? { ...stored.page, items: items } : null,
      retry: () => void refreshScope(key)
    }),
    [stored, items, key]
  );
}

export function applyTaskWorkChanged(event: TaskWorkChangedEvent): void {
  useTaskStore.setState((state) => {
    const live = new Map(state.live).set(event.item_id, event);
    if (event.state !== "ended" || !state.stops.has(event.item_id)) return { live };
    const stops = new Map(state.stops);
    stops.delete(event.item_id);
    return { live, stops };
  });
}

export async function resyncTaskScopes(): Promise<boolean> {
  useTaskStore.setState({ live: new Map() });
  await Promise.all([...scopes.keys()].map((key) => refreshScope(key, true)));
  return [...scopes.keys()].every(
    (key) => useTaskStore.getState().pages.get(key)?.phase === LOAD_PHASE.ready
  );
}

function setStop(itemId: string, stop: TaskStopState | null): void {
  useTaskStore.setState((state) => {
    const stops = new Map(state.stops);
    if (stop === null) stops.delete(itemId);
    else stops.set(itemId, stop);
    return { stops };
  });
}

export async function stopTask(item: SpaceTask): Promise<StopSpaceTaskResponse | null> {
  const current = useTaskStore.getState().stops.get(item.item_id);
  if (current?.phase === "requested") return null;
  setStop(item.item_id, { phase: "requested" });
  try {
    const response = await stopSpaceTask(useTaskStore.getState().tasks.get(item.item_id) ?? item);
    ingest([response.task], ++requestSequence);
    const failed = response.runs.filter((run) => run.outcome === "failed").length;
    setStop(item.item_id, stopAfterReceipt(response.state, failed));
    return response;
  } catch (error) {
    console.warn("[arden] Task stop failed", { itemId: item.item_id, error });
    if (isApiStatus(error, 409)) setStop(item.item_id, { phase: "conflict" });
    else setStop(item.item_id, { phase: "failed", error: userErrorText(error) });
    return null;
  } finally {
    await Promise.all([
      refreshTasks({ itemId: item.item_id }),
      refreshQuestions({ session_id: null, item_id: item.item_id, space_ids: null })
    ]);
  }
}

async function mutateTask(
  item: SpaceTask,
  write: (current: SpaceTask) => Promise<SpaceTask>
): Promise<void> {
  if (useTaskStore.getState().busy.has(item.item_id)) return;
  useTaskStore.setState((state) => ({ busy: new Set(state.busy).add(item.item_id) }));
  try {
    const task = await write(useTaskStore.getState().tasks.get(item.item_id) ?? item);
    ingest([task], ++requestSequence);
  } finally {
    useTaskStore.setState((state) => {
      const busy = new Set(state.busy);
      busy.delete(item.item_id);
      return { busy, tasks: retainedTasks({ ...state, busy }, state.pages) };
    });
    await Promise.all([
      refreshTasks({ itemId: item.item_id }),
      refreshQuestions({ session_id: null, item_id: item.item_id, space_ids: null })
    ]);
  }
}

export const changeTask = (item: SpaceTask, changes: ReadonlyArray<TaskEdit>): Promise<void> =>
  mutateTask(item, (current) => updateSpaceTask(current, changes));

export async function moveTaskToChat(input: { itemId: string; sessionId: string }): Promise<void> {
  await moveTaskToChatApi(input);
  await Promise.all([
    refreshTasks({ itemId: input.itemId }),
    refreshQuestions({ session_id: input.sessionId, item_id: input.itemId, space_ids: null })
  ]);
}

export async function commentTask(itemId: string, body: string): Promise<void> {
  if (useTaskStore.getState().busy.has(itemId)) return;
  useTaskStore.setState((state) => ({ busy: new Set(state.busy).add(itemId) }));
  try {
    await createSpaceTaskComment(itemId, body);
  } finally {
    useTaskStore.setState((state) => {
      const busy = new Set(state.busy);
      busy.delete(itemId);
      return { busy, tasks: retainedTasks({ ...state, busy }, state.pages) };
    });
  }
  void refreshTasks({ itemId }).catch(() => undefined);
}

export function readTaskResult(result: SpaceWorkPage["results"][number]): Promise<void> {
  const key = JSON.stringify([result.item_id, result.result_key]);
  const pending = resultReads.get(key);
  if (pending) return pending;
  const request = markTaskResultRead({ itemId: result.item_id, resultKey: result.result_key })
    .then(() => {
      useTaskStore.setState((state) => ({
        pages: new Map(
          [...state.pages].map(([scope, entry]) => [
            scope,
            entry.page
              ? {
                  ...entry,
                  page: {
                    ...entry.page,
                    results: entry.page.results.map((current) =>
                      current.item_id === result.item_id && current.result_key === result.result_key
                        ? { ...current, unseen: false }
                        : current
                    )
                  }
                }
              : entry
          ])
        )
      }));
      useStore.setState((state) => {
        let changed = false;
        const detailByKey = Object.fromEntries(
          Object.entries(state.spaces.detailByKey).map(([spaceKey, detail]) => {
            if (
              !detail.work.results.some(
                (current) =>
                  current.item_id === result.item_id &&
                  current.result_key === result.result_key &&
                  current.unseen
              )
            )
              return [spaceKey, detail];
            changed = true;
            return [
              spaceKey,
              {
                ...detail,
                work: {
                  ...detail.work,
                  results: detail.work.results.map((current) =>
                    current.item_id === result.item_id && current.result_key === result.result_key
                      ? { ...current, unseen: false }
                      : current
                  )
                }
              }
            ];
          })
        );
        if (!changed) return state;
        return { spaces: { ...state.spaces, detailByKey } };
      });
    })
    .finally(() => {
      resultReads.delete(key);
    });
  resultReads.set(key, request);
  return request;
}

function stopAfterReceipt(
  state: StopSpaceTaskResponse["state"],
  failed: number
): TaskStopState | null {
  if (state === "partial") return { phase: "partial", failed };
  return state === "finished" ? null : { phase: "acknowledged" };
}
