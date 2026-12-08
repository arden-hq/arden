import { afterFrames } from "@/lib/dom/schedule";
import {
  resolveAppDestinationRefIn,
  spaceDestinationOf,
  taskDestinationOf
} from "@/actions/appDestinationRef";
import { loadedTaskOf, spaceOf, taskItemIdOf } from "@/actions/linkRecords";
import { sessionById } from "@/stores/session-sets";
import { focusMessageInChat, jumpToLatest } from "@/actions/messageJump";
import { askArdenPrompt, askArdenTitle, type AskArdenContext } from "@/domain/work/askArden";
import type { RunQuestion } from "@arden-hq/protocol/runs";
import {
  HOME_CHAT,
  SOURCE_TURN,
  TASK_SPACE,
  type SpaceTask,
  type SpaceTaskSource
} from "@arden-hq/protocol/spaces/work";
import { fetchRunDetail } from "@/api/runs";
import { openTaskPeek } from "@/stores/tasks";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { selectRoute } from "@/lib/shell/route";
import { routeDestination, WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import { type PanelOpen, type RoutePanel } from "@/stores/workspace";
import type { AppDestination } from "@/api/navigation";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { type AppDestinationRef, APP_DESTINATION_REF_KIND } from "@/lib/navigation/appDestination";
import type { LoadHistoryOptions } from "@/actions/history";
import { goToNewSessionHome, provisionSession, switchSession } from "@/actions/sessions";
import { resolveSessionRef, SessionUnavailableError } from "@/actions/session-roster";
import { appHistory, replacesHistoryEntry, sameDestination } from "@/lib/navigation/appHistory";
import { publishHistory } from "@/lib/navigation/historyAvailability";
import { rememberReloadPlace } from "@/lib/navigation/reloadPlace";
import { withNavigationGuard } from "@/lib/navigation/navigationGuard";
import { getState, setState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { composerDraftKey } from "@/stores/composer-draft";
import { openMainSpace, openSpace, type SpaceOpening } from "@/actions/spaces/detail";
import { landOnChatKey } from "@/lib/navigation/chatLanding";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { type AppNavigationResult } from "@/actions/navigationResult";

async function enterPanel(open: PanelOpen<RoutePanel>): Promise<void> {
  const intent = beginNavigation();
  const route = WORKSPACE_ROUTES[open.panel].route;
  setState({ pendingSessionId: null });
  getState().openPanel(open);
  if (route.ready) return;
  try {
    await route.prepare();
  } catch (error) {
    if (!intent.aborted) throw error;
  }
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

export function currentDestination(): AppDestination {
  const state = getState();
  const route = selectRoute(state);
  if (route.panel && state.workspace && state.workspace.panel !== "settings")
    return routeDestination(state.workspace);
  if (route.sessionId)
    return { kind: "session", session_id: route.sessionId, turn: { kind: "latest" } };
  if (route.spaceKey) return { kind: "space", space_id: route.spaceKey };
  return route.newChat
    ? { kind: "home", newChatSpaceId: state.pendingNewChatSpaceId }
    : { kind: "home" };
}

export const openAutomationTarget = (taskId: string, options?: { run: "latest" }): Promise<void> =>
  enterPanel(automationsOpen(taskId, options));

function taskLoadedFor(reference: AppDestinationRef): SpaceTask | undefined {
  return reference.kind === APP_DESTINATION_REF_KIND.task ||
    reference.kind === APP_DESTINATION_REF_KIND.taskFile
    ? loadedTaskOf(reference)
    : undefined;
}

async function resolveAppDestinationRef(
  reference: AppDestinationRef
): Promise<AppDestination | undefined> {
  const projected = resolveAppDestinationRefIn(getState(), reference, taskLoadedFor(reference));
  if (projected !== undefined) return projected;
  if (reference.kind === APP_DESTINATION_REF_KIND.space && "space_ref" in reference)
    return spaceDestinationOf(await spaceOf(reference));
  if (reference.kind === APP_DESTINATION_REF_KIND.task && "task_ref" in reference)
    return taskDestinationOf(reference, await taskItemIdOf(reference));
  if (reference.kind === APP_DESTINATION_REF_KIND.taskFile && "task_ref" in reference)
    return taskDestinationOf(reference, await taskItemIdOf(reference), reference.attachment_id);
  if (reference.kind === APP_DESTINATION_REF_KIND.automation && reference.automation_ref != null) {
    await automationsRemote.read();
    return resolveAppDestinationRefIn(getState(), reference, undefined);
  }
  if (reference.kind === APP_DESTINATION_REF_KIND.session) {
    const session = await resolveSessionRef(reference.session_ref);
    return session === null
      ? undefined
      : {
          kind: "session",
          session_id: session.session_id,
          turn:
            !("turn_id" in reference) || reference.turn_id === null
              ? { kind: "latest" }
              : { kind: "turn", turn_id: reference.turn_id }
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

const arrivalOf = (opening: SpaceOpening): AppNavigationResult =>
  opening === "failed"
    ? { ok: false, error: "That space did not open.", reason: "resolve_failed" }
    : { ok: true };

async function applyDestination(destination: AppDestination): Promise<AppNavigationResult> {
  beginNavigation();
  const state = getState();
  switch (destination.kind) {
    case "home":
      if (destination.newChatSpaceId === undefined) return arrivalOf(await openMainSpace());
      goToNewSessionHome(destination.newChatSpaceId);
      setState({ newChatOpen: true });
      return { ok: true };
    case "session":
      try {
        await switchSession(
          destination.session_id,
          destination.turn.kind === "latest"
            ? undefined
            : { around: destination.turn.turn_id, focusMessageId: destination.turn.turn_id }
        );
      } catch (error) {
        if (error instanceof SessionUnavailableError)
          return { ok: false, error: error.message, reason: "unavailable" };
        throw error;
      }
      return { ok: true };
    case "settings":
      state.openPanel(
        destination.tab.kind === "target"
          ? {
              panel: "settings",
              tab: destination.tab.tab_id,
              target: destination.tab.target_id
            }
          : {
              panel: "settings",
              tab: destination.tab.kind === "tab" ? destination.tab.tab_id : null,
              target: null
            }
      );
      return { ok: true };
    case "automation":
      if (destination.target.kind === "automation") {
        const taskId = destination.target.task_id;
        if (!automationsRemote.get()?.some((a) => a.task_id === taskId))
          return {
            ok: false,
            error: "That automation is no longer available.",
            reason: "unavailable"
          };
        await openAutomationTarget(taskId);
      } else await enterPanel(WORKSPACE_ROUTES.automations.home);
      return { ok: true };
    case "task":
      openTaskPeek(destination.item_id, null, destination.file ?? null);
      return { ok: true };
    case "memory":
      await enterPanel(
        memoryOpen(destination.target.kind === "page" ? destination.target.path : null)
      );
      return { ok: true };
    case "space":
      if (!state.spaces.recordsById[destination.space_id])
        return { ok: false, error: "That space is no longer available.", reason: "unavailable" };
      return arrivalOf(await openSpace(destination.space_id));
  }
}

export function recordCurrentDestination(): void {
  const now = currentDestination();
  rememberReloadPlace(now.kind === "session" ? now.session_id : undefined);
  const current = appHistory.current;
  if (current && sameDestination(current, now)) return;
  const spaceOf = (id: string) => {
    const s = sessionById(getState().sessions, id);
    return s === undefined ? undefined : spaceIdOf(s.space);
  };
  if (current && replacesHistoryEntry(current, now, spaceOf)) appHistory.replaceCurrent(now);
  else appHistory.push(now);
  publishHistory();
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

function reported(move: () => void | Promise<unknown>): Promise<void> {
  return Promise.resolve(move()).then(
    () => undefined,
    (error: unknown) => {
      showToast({
        id: "navigation-failed",
        title: "Couldn’t open that page",
        status: "failed",
        detail: reportActionFailure("open page", error),
        target: { kind: "destination", destination: currentDestination() }
      });
    }
  );
}

function guarded(move: () => void | Promise<unknown>): Promise<void> {
  return new Promise((arrived) => {
    withNavigationGuard(() => {
      void reported(move).then(arrived);
    });
  });
}

function guardedResult(move: () => Promise<AppNavigationResult>): Promise<AppNavigationResult> {
  return new Promise((arrived) => {
    withNavigationGuard(() => {
      try {
        void Promise.resolve(move()).then(arrived, (error: unknown) =>
          arrived({
            ok: false,
            error: reportActionFailure("open destination", error),
            reason: "resolve_failed"
          })
        );
      } catch (error) {
        arrived({
          ok: false,
          error: reportActionFailure("open destination", error),
          reason: "resolve_failed"
        });
      }
    });
  });
}

export const askArden = (context: AskArdenContext): Promise<void> =>
  guarded(async () => {
    const intent = beginNavigation();
    const session = await provisionSession(null, { name: askArdenTitle(context) });
    getState().patchComposerDraft(composerDraftKey(session.session_id), {
      text: askArdenPrompt(context),
      images: [],
      replyTo: null
    });
    if (!intent.aborted) {
      await switchSession(session.session_id);
      afterFrames(1, () => {
        if (getState().currentSessionId === session.session_id)
          document.getElementById("message-input")?.focus({ preventScroll: true });
      });
    }
  });

export const navigateNewChat = (spaceId: string | null = null): Promise<void> =>
  guarded(() => {
    goToNewSessionHome(spaceId);
    setState({ newChatOpen: true });
  });
export const navigateHome = (): Promise<void> => guarded(() => openMainSpace());
export const navigateToSession = (
  sessionId: string,
  historyOptions?: LoadHistoryOptions
): Promise<void> => guarded(() => switchSession(sessionId, historyOptions));
export const openChatUnguarded = (sessionId: string): Promise<void> =>
  reported(() => switchSession(sessionId));

export const navigateToMessage = (sessionId: string, messageId: string): Promise<void> =>
  guarded(() => {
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

export const navigateToTaskSource = (
  source: Extract<SpaceTaskSource, { kind: "chat" }>
): Promise<AppNavigationResult> =>
  guardedResult(async () => {
    try {
      await switchSession(
        source.session_id,
        source.turn.kind === SOURCE_TURN.whole_chat
          ? undefined
          : { around: source.turn.turn_id, focusMessageId: source.turn.turn_id }
      );
      return getState().currentSessionId === source.session_id
        ? { ok: true }
        : {
            ok: false,
            error: "Opening the source Chat was interrupted.",
            reason: "resolve_failed"
          };
    } catch (error) {
      if (error instanceof SessionUnavailableError)
        return {
          ok: false,
          error: "That source Chat is no longer available.",
          reason: "unavailable"
        };
      return {
        ok: false,
        error: reportActionFailure("open source Chat", error, { context: { source } }),
        reason: "resolve_failed"
      };
    }
  });

export const navigateToQuestion = (question: RunQuestion): Promise<void> =>
  guarded(async () => {
    await switchSession(question.destination_session_id);
    if (getState().currentSessionId === question.destination_session_id)
      landOnChatKey([question.question_id]);
  });

export const navigateToRun = (runId: string, options?: { position: "latest" }): Promise<void> =>
  guarded(async () => {
    const intent = beginNavigation();
    const run = await fetchRunDetail(runId);
    if (intent.aborted) return;
    await switchSession(
      run.session_id,
      options ? {} : { around: run.turn_id, focusMessageId: run.turn_id }
    );
    if (options && getState().currentSessionId === run.session_id) jumpToLatest("instant");
  });

export const navigateToSpace = (key: string): Promise<void> => guarded(() => openSpace(key));
export function navigateToTaskHome(task: Pick<SpaceTask, "space" | "home_chat">): Promise<void> {
  if (task.space.kind === TASK_SPACE.space) return navigateToSpace(task.space.space_id);
  if (task.home_chat.kind === HOME_CHAT.chat) return navigateToSession(task.home_chat.session_id);
  return Promise.resolve();
}
export async function navigateToTaskAnswer(question: RunQuestion): Promise<boolean> {
  await navigateToQuestion(question);
  return getState().currentSessionId === question.destination_session_id;
}
export const navigateToAutomations = (
  taskId?: string | null,
  options?: { run: "latest" }
): Promise<void> => guarded(() => enterPanel(automationsOpen(taskId, options)));
export const navigateToAutomationTarget = (
  taskId: string,
  options?: { run: "latest" }
): Promise<void> => guarded(() => openAutomationTarget(taskId, options));
export const navigateToMemory = (path?: string, anchor?: string): Promise<void> =>
  guarded(() => enterPanel(memoryOpen(path, anchor)));
export const navigateToPanel = (panel: RoutePanel): Promise<void> =>
  guarded(() => enterPanel(WORKSPACE_ROUTES[panel].home));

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
  const intent = beginNavigation();
  try {
    const destination = await resolveAppDestinationRef(reference);
    if (intent.aborted) return { ok: false, error: "", reason: "cancelled" };
    if (destination === undefined) {
      return {
        ok: false,
        error: "That destination is no longer available.",
        reason: "unavailable"
      };
    }
    return await guardedResult(async () => {
      if (intent.aborted) return { ok: false, error: "", reason: "cancelled" };
      return applyAppDestination(destination);
    });
  } catch (error) {
    if (intent.aborted) return { ok: false, error: "", reason: "cancelled" };
    return {
      ok: false,
      error: reportActionFailure("resolve destination", error),
      reason: "resolve_failed"
    };
  }
}

export const goBack = (): Promise<void> =>
  appHistory.canBack ? guarded(() => step("back")) : Promise.resolve();
export const goForward = (): Promise<void> =>
  appHistory.canForward ? guarded(() => step("forward")) : Promise.resolve();
