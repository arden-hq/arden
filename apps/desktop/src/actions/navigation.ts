import { sessionByRef } from "@/stores/session-sets";
import { focusMessageInChat, jumpToLatest } from "@/actions/messageJump";
import { askArdenPrompt, askArdenTitle, type AskArdenContext } from "@/domain/work/askArden";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import type { SpaceTaskSource } from "@arden-hq/protocol/spaces/work";
import { fetchRunDetail } from "@/api/runs";
import { openTaskPeek } from "@/stores/tasks";
import type { PreparedRoute } from "@/lib/navigation/preparedRoute";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { selectRoute } from "@/lib/shell/route";
import { routeDestination, WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import type { PanelOpen, RoutePanel } from "@/stores/workspace";
import type { AppDestination } from "@/api/navigation";
import type { AppDestinationRef } from "@/lib/navigation/appDestination";
import type { LoadHistoryOptions } from "@/actions/history";
import {
  goToNewSessionHome,
  provisionSession,
  resolveSessionId,
  resolveSessionRef,
  switchSession
} from "@/actions/sessions";
import { appHistory, sameDestination } from "@/lib/navigation/appHistory";
import { rememberReloadPlace, takeReloadPlace } from "@/lib/navigation/reloadPlace";
import { withNavigationGuard } from "@/lib/navigation/navigationGuard";
import { getState, setState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { composerDraftKey } from "@/stores/composer-draft";
import type { State } from "@/stores/types";
import { openSpace } from "@/actions/spaces/detail";
import { landOnChatKey } from "@/lib/navigation/chatLanding";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

async function enterPreparedRoute(route: PreparedRoute, enter: () => void): Promise<void> {
  const intent = beginNavigation();
  setState({ pendingSessionId: null });
  enter();
  if (route.ready) return;
  try {
    await route.prepare();
  } catch (error) {
    if (!intent.aborted) throw error;
  }
}

function enterPanel(open: PanelOpen<RoutePanel>): Promise<void> {
  return enterPreparedRoute(WORKSPACE_ROUTES[open.panel].route, () => getState().openPanel(open));
}

const automationsOpen = (
  taskId: string | null | undefined,
  options?: { run: "latest" }
): PanelOpen<"automations"> => ({
  panel: "automations",
  target: taskId ? { id: taskId, run: options?.run ?? null } : null
});

const memoryOpen = (path: string | null | undefined, anchor?: string): PanelOpen<"memory"> => ({
  panel: "memory",
  target: path ? { path, anchor: anchor || null } : null
});

export type AppNavigationResult =
  | { ok: true }
  | { ok: false; error: string; reason?: "unavailable" | "resolve_failed" };

/** Whether back/forward are available, as a bitmask so useSyncExternalStore
 *  gets a referentially stable snapshot without allocating an object per
 *  read. */
const CAN_BACK = 1;
const CAN_FORWARD = 2;
const historyListeners = new Set<() => void>();
let historySnapshot = 0;

function publishHistory(): void {
  const next = (appHistory.canBack ? CAN_BACK : 0) | (appHistory.canForward ? CAN_FORWARD : 0);
  if (next === historySnapshot) return;
  historySnapshot = next;
  for (const listener of historyListeners) listener();
}

export function subscribeToHistory(listener: () => void): () => void {
  historyListeners.add(listener);
  return () => {
    historyListeners.delete(listener);
  };
}

export function getHistorySnapshot(): number {
  return historySnapshot;
}

export function readHistoryAvailability(snapshot: number) {
  return {
    canBack: (snapshot & CAN_BACK) !== 0,
    canForward: (snapshot & CAN_FORWARD) !== 0
  };
}

export function currentDestination(): AppDestination {
  const state = getState();
  const route = selectRoute(state);
  if (route.panel && state.workspace && state.workspace.panel !== "settings")
    return routeDestination(state.workspace);
  if (route.sessionId) return { kind: "session", session_id: route.sessionId };
  if (route.spaceKey) return { kind: "space", space_id: route.spaceKey };
  return route.newChat
    ? { kind: "home", newChatSpaceId: state.pendingNewChatSpaceId }
    : { kind: "home" };
}

export async function openAutomationTarget(
  taskId: string,
  options?: { run: "latest" }
): Promise<void> {
  await enterPanel(automationsOpen(taskId, options));
}

function resolveAppDestinationRefIn(
  state: State,
  reference: AppDestinationRef
): AppDestination | undefined {
  switch (reference.kind) {
    case "home":
      return { kind: "home" };
    case "settings":
      return reference.tab === undefined
        ? { kind: "settings" }
        : { kind: "settings", tab: reference.tab };
    case "memory":
      return reference.path === undefined
        ? { kind: "memory" }
        : { kind: "memory", path: reference.path };
    case "session": {
      const turn = reference.turn_id === undefined ? {} : { turn_id: reference.turn_id };
      const session = sessionByRef(state.sessions, reference.session_ref);
      if (session !== undefined)
        return { kind: "session", session_id: session.session_id, ...turn };

      const agentSessionId = Object.values(state.backgroundAgents.rows).find(
        (agent) => agent.agentRef === reference.session_ref
      )?.childSessionId;
      return agentSessionId === undefined
        ? undefined
        : { kind: "session", session_id: agentSessionId, ...turn };
    }
    case "automation": {
      if (reference.automation_ref === undefined) return { kind: "automation" };
      const automation = automationsRemote
        .get()
        ?.find((candidate) => candidate.automation_ref === reference.automation_ref);
      return automation === undefined
        ? undefined
        : { kind: "automation", task_id: automation.task_id };
    }
    case "task":
      return { kind: "task", item_id: reference.item_id };
    case "task_file":
      return { kind: "task", item_id: reference.item_id, file: reference.attachment_id };
    case "space":
      return Object.hasOwn(state.spaces.recordsById, reference.space_id)
        ? { kind: "space", space_id: reference.space_id }
        : undefined;
  }
}

export function appDestinationRefResolvesIn(state: State, reference: AppDestinationRef): boolean {
  return resolveAppDestinationRefIn(state, reference) !== undefined;
}

async function resolveAppDestinationRef(
  reference: AppDestinationRef
): Promise<AppDestination | undefined> {
  const projected = resolveAppDestinationRefIn(getState(), reference);
  if (projected !== undefined) return projected;
  if (reference.kind === "automation" && reference.automation_ref !== undefined) {
    await automationsRemote.read();
    return resolveAppDestinationRefIn(getState(), reference);
  }
  if (reference.kind === "session") {
    const session = await resolveSessionRef(reference.session_ref);
    return session === null
      ? undefined
      : {
          kind: "session",
          session_id: session.session_id,
          ...(reference.turn_id === undefined ? {} : { turn_id: reference.turn_id })
        };
  }
  return undefined;
}

export async function applyAppDestination(
  destination: AppDestination
): Promise<AppNavigationResult> {
  try {
    return await applyDestination(destination);
  } catch (error) {
    return { ok: false, error: String(error), reason: "resolve_failed" };
  }
}

async function applyDestination(destination: AppDestination): Promise<AppNavigationResult> {
  const intent = beginNavigation();
  const state = getState();
  switch (destination.kind) {
    case "home":
      goToNewSessionHome(destination.newChatSpaceId ?? null);
      if (destination.newChatSpaceId !== undefined) setState({ newChatOpen: true });
      return { ok: true };
    case "session":
      if (!isKnownSessionId(destination.session_id)) {
        try {
          if ((await resolveSessionId(destination.session_id)) === null) {
            return { ok: false, error: "That chat is no longer available.", reason: "unavailable" };
          }
        } catch (error) {
          return { ok: false, error: String(error), reason: "resolve_failed" };
        }
      }
      if (intent.aborted) return { ok: true };
      await switchSession(
        destination.session_id,
        destination.turn_id === undefined
          ? undefined
          : { around: destination.turn_id, focusMessageId: destination.turn_id }
      );
      return { ok: true };
    case "settings":
      state.openPanel({ panel: "settings", tab: destination.tab ?? null });
      return { ok: true };
    case "automation":
      if (
        destination.task_id &&
        !automationsRemote.get()?.some((automation) => automation.task_id === destination.task_id)
      ) {
        return {
          ok: false,
          error: "That automation is no longer available.",
          reason: "unavailable"
        };
      }
      if (destination.task_id) await openAutomationTarget(destination.task_id);
      else await enterPanel(WORKSPACE_ROUTES.automations.home);
      return { ok: true };
    case "task":
      openTaskPeek(
        destination.item_id,
        destination.file === undefined ? {} : { file: destination.file }
      );
      return { ok: true };
    case "memory":
      await enterPanel(memoryOpen(destination.path));
      return { ok: true };
    case "space":
      if (!state.spaces.recordsById[destination.space_id]) {
        return { ok: false, error: "That space is no longer available.", reason: "unavailable" };
      }
      await openSpace(destination.space_id);
      return { ok: true };
  }
}

function knownSessionIdIn(state: State, sessionId: string): boolean {
  return (
    state.sessions.some((session) => session.session_id === sessionId) ||
    Object.values(state.backgroundAgents.rows).some((agent) => agent.childSessionId === sessionId)
  );
}

function isKnownSessionId(sessionId: string): boolean {
  return knownSessionIdIn(getState(), sessionId);
}

export function recordCurrentDestination(): void {
  const now = currentDestination();
  rememberReloadPlace(now.kind === "session" ? now.session_id : undefined);
  const current = appHistory.current;
  if (current && sameDestination(current, now)) return;
  if (current && resolves(current, now)) {
    appHistory.replaceCurrent(now);
    publishHistory();
    return;
  }
  appHistory.push(now);
  publishHistory();
}

function resolves(current: AppDestination, next: AppDestination): boolean {
  if (current.kind !== next.kind) return false;
  if (current.kind === "memory" && next.kind === "memory") return (current.path ?? null) === null;
  if (current.kind === "automation" && next.kind === "automation")
    return (current.task_id ?? null) === null;
  return false;
}

async function step(movement: "back" | "forward"): Promise<void> {
  const target = movement === "back" ? appHistory.back() : appHistory.forward();
  if (!target) return;
  const result = await applyAppDestination(target);
  if (!result.ok) {
    if (result.reason === "unavailable") await step(movement);
    else {
      if (movement === "back") appHistory.forward();
      else appHistory.back();
      publishHistory();
      throw new Error(result.error);
    }
  }
  publishHistory();
}

function guarded(move: () => void | Promise<unknown>): Promise<void> {
  return new Promise((arrived) => {
    withNavigationGuard(() => {
      void Promise.resolve(move()).then(
        () => arrived(),
        (error: unknown) => {
          showToast({
            id: "navigation-failed",
            title: "Couldn’t open that page",
            status: "failed",
            detail: reportActionFailure("open page", error),
            target: { kind: "destination", destination: currentDestination() }
          });
          arrived();
        }
      );
    });
  });
}

function guardedResult(move: () => Promise<AppNavigationResult>): Promise<AppNavigationResult> {
  return new Promise((arrived) => {
    withNavigationGuard(() => {
      void Promise.resolve()
        .then(move)
        .then(arrived, (error: unknown) => {
          arrived({
            ok: false,
            error: reportActionFailure("open destination", error),
            reason: "resolve_failed"
          });
        });
    });
  });
}

export function askArden(context: AskArdenContext): Promise<void> {
  return guarded(async () => {
    const intent = beginNavigation();
    const session = await provisionSession(null, { name: askArdenTitle(context) });
    getState().patchComposerDraft(composerDraftKey(session.session_id), {
      text: askArdenPrompt(context),
      images: [],
      replyTo: null,
      recipe: null
    });
    if (!intent.aborted) {
      await switchSession(session.session_id);
      requestAnimationFrame(() => {
        if (getState().currentSessionId === session.session_id)
          document.getElementById("message-input")?.focus({ preventScroll: true });
      });
    }
  });
}

export function navigateNewChat(spaceId: string | null = null): Promise<void> {
  return guarded(() => {
    goToNewSessionHome(spaceId);
    setState({ newChatOpen: true });
  });
}

export function navigateHome(spaceId: string | null = null): Promise<void> {
  return guarded(() => goToNewSessionHome(spaceId));
}

export function navigateToSession(
  sessionId: string,
  historyOptions?: LoadHistoryOptions
): Promise<void> {
  return guarded(() => switchSession(sessionId, historyOptions));
}

export function navigateToMessage(sessionId: string, messageId: string): Promise<void> {
  return guarded(() => {
    const state = getState();
    const loaded =
      state.currentSessionId === sessionId &&
      state.order.some((id) => (state.messages.get(id)?.sourceMessageId ?? id) === messageId);
    if (loaded) {
      focusMessageInChat(sessionId, messageId);
      return;
    }
    return switchSession(sessionId, { around: messageId, focusMessageId: messageId });
  });
}

export function navigateToTaskSource(
  source: Extract<SpaceTaskSource, { kind: "chat" }>
): Promise<AppNavigationResult> {
  return guardedResult(async () => {
    if (!isKnownSessionId(source.session_id)) {
      try {
        const resolved = await resolveSessionId(source.session_id);
        if (resolved === null) {
          return {
            ok: false,
            error: "That source Chat is no longer available.",
            reason: "unavailable"
          };
        }
      } catch (error) {
        return {
          ok: false,
          error: reportActionFailure("open source Chat", error, { context: { source } }),
          reason: "resolve_failed"
        };
      }
    }

    try {
      const historyOptions = !source.turn_id
        ? undefined
        : { around: source.turn_id, focusMessageId: source.turn_id };
      await switchSession(source.session_id, historyOptions);
      if (getState().currentSessionId !== source.session_id) {
        return {
          ok: false,
          error: "Opening the source Chat was interrupted.",
          reason: "resolve_failed"
        };
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: reportActionFailure("open source Chat", error, { context: { source } }),
        reason: "resolve_failed"
      };
    }
  });
}

export function navigateToQuestion(question: RunQuestion): Promise<void> {
  return guarded(async () => {
    const intent = beginNavigation();
    const session = await resolveSessionId(question.destination_session_id);
    if (intent.aborted) return;
    if (session === null) throw new Error("The question's chat is no longer available.");
    await switchSession(question.destination_session_id);
    if (getState().currentSessionId === question.destination_session_id)
      landOnChatKey([question.question_id]);
  });
}

export function navigateToRun(runId: string, options?: { position: "latest" }): Promise<void> {
  return guarded(async () => {
    const intent = beginNavigation();
    const run = await fetchRunDetail(runId);
    if (intent.aborted) return;
    await resolveSessionId(run.session_id);
    if (intent.aborted) return;
    await switchSession(
      run.session_id,
      options?.position === "latest" ? {} : { around: run.turn_id, focusMessageId: run.turn_id }
    );
    if (options?.position === "latest" && getState().currentSessionId === run.session_id) {
      jumpToLatest("instant");
    }
  });
}

export function navigateToSpace(key: string): Promise<void> {
  return guarded(() => openSpace(key));
}

interface TaskPlace {
  readonly space_id: string | null;
  readonly home_session_id: string | null;
}

export function navigateToTaskHome(task: TaskPlace): Promise<void> {
  if (task.space_id !== null) return navigateToSpace(task.space_id);
  if (task.home_session_id !== null) return navigateToSession(task.home_session_id);
  return Promise.resolve();
}

export async function navigateToTaskAnswer(question: RunQuestion): Promise<boolean> {
  await navigateToQuestion(question);
  return getState().currentSessionId === question.destination_session_id;
}

export function navigateToAutomations(
  taskId?: string | null,
  options?: { run: "latest" }
): Promise<void> {
  return guarded(() => enterPanel(automationsOpen(taskId, options)));
}

export function navigateToAutomationTarget(
  taskId: string,
  options?: { run: "latest" }
): Promise<void> {
  return guarded(() => openAutomationTarget(taskId, options));
}

export function navigateToMemory(path?: string, anchor?: string): Promise<void> {
  return guarded(() => enterPanel(memoryOpen(path, anchor)));
}

export function navigateToPanel(panel: RoutePanel): Promise<void> {
  return guarded(() => enterPanel(WORKSPACE_ROUTES[panel].home));
}

export async function restoreReloadPlace(): Promise<void> {
  const sessionId = takeReloadPlace();
  if (sessionId === undefined) return;
  if (currentDestination().kind !== "home") return;
  const result = await navigateToDestination({ kind: "session", session_id: sessionId });
  if (!result.ok) console.warn("[arden] chat after reload unavailable", result.error);
}

export async function navigateToDestination(
  destination: AppDestination
): Promise<AppNavigationResult> {
  let result: AppNavigationResult = { ok: true };
  await guarded(async () => {
    result = await applyAppDestination(destination);
  });
  return result;
}

export async function navigateToAppDestinationRef(
  reference: AppDestinationRef
): Promise<AppNavigationResult> {
  try {
    const destination = await resolveAppDestinationRef(reference);
    if (destination === undefined) {
      return {
        ok: false,
        error: "That destination is no longer available.",
        reason: "unavailable"
      };
    }
    return navigateToDestination(destination);
  } catch (error) {
    return {
      ok: false,
      error: reportActionFailure("resolve destination", error),
      reason: "resolve_failed"
    };
  }
}

export function goBack(): Promise<void> {
  if (!appHistory.canBack) return Promise.resolve();
  return guarded(() => step("back"));
}

export function goForward(): Promise<void> {
  if (!appHistory.canForward) return Promise.resolve();
  return guarded(() => step("forward"));
}
