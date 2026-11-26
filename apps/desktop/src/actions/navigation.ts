import { afterFrames } from "@/lib/dom/schedule";
import { resolveAppDestinationRefIn } from "@/actions/appDestinationRef";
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
import type { PreparedRoute } from "@/lib/navigation/preparedRoute";
import { beginNavigation } from "@/lib/navigation/navigationIntent";
import { selectRoute } from "@/lib/shell/route";
import { routeDestination, WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import { type PanelOpen, type RoutePanel, WORKSPACE_PANEL } from "@/stores/workspace";
import type { AppDestination } from "@/api/navigation";
import {
  APP_DESTINATION_KIND,
  AUTOMATION_DESTINATION,
  MEMORY_DESTINATION,
  SESSION_DESTINATION_TURN,
  SETTINGS_DESTINATION_TAB
} from "@/lib/protocolValues/misc";
import { spaceIdOf } from "@arden-hq/protocol/sessions";
import { type AppDestinationRef, APP_DESTINATION_REF_KIND } from "@/lib/navigation/appDestination";
import type { LoadHistoryOptions } from "@/actions/history";
import { goToNewSessionHome, provisionSession, switchSession } from "@/actions/sessions";
import { resolveSessionId, resolveSessionRef } from "@/actions/session-roster";
import { appHistory, replacesHistoryEntry, sameDestination } from "@/lib/navigation/appHistory";
import { publishHistory } from "@/lib/navigation/historyAvailability";
import { rememberReloadPlace } from "@/lib/navigation/reloadPlace";
import { withNavigationGuard } from "@/lib/navigation/navigationGuard";
import { getState, setState } from "@/stores";
import { automationsRemote } from "@/stores/server-lists";
import { composerDraftKey } from "@/stores/composer-draft";
import type { State } from "@/stores/types";
import {
  openMainSpace,
  openSpace,
  type SpaceOpening,
  SPACE_OPENING
} from "@/actions/spaces/detail";
import { landOnChatKey } from "@/lib/navigation/chatLanding";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";
import {
  APP_NAVIGATION_FAILURE_REASON,
  type AppNavigationResult
} from "@/actions/navigationResult";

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

export function currentDestination(): AppDestination {
  const state = getState();
  const route = selectRoute(state);
  if (route.panel && state.workspace && state.workspace.panel !== WORKSPACE_PANEL.settings)
    return routeDestination(state.workspace);
  if (route.sessionId)
    return {
      kind: "session",
      session_id: route.sessionId,
      turn: { kind: SESSION_DESTINATION_TURN.latest }
    };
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

async function resolveAppDestinationRef(
  reference: AppDestinationRef
): Promise<AppDestination | undefined> {
  const projected = resolveAppDestinationRefIn(getState(), reference);
  if (projected !== undefined) return projected;
  if (
    reference.kind === APP_DESTINATION_REF_KIND.automation &&
    reference.automation_ref !== undefined
  ) {
    await automationsRemote.read();
    return resolveAppDestinationRefIn(getState(), reference);
  }
  if (reference.kind === APP_DESTINATION_REF_KIND.session) {
    const session = await resolveSessionRef(reference.session_ref);
    return session === null
      ? undefined
      : {
          kind: "session",
          session_id: session.session_id,
          turn:
            reference.turn_id === undefined
              ? { kind: SESSION_DESTINATION_TURN.latest }
              : { kind: SESSION_DESTINATION_TURN.turn, turn_id: reference.turn_id }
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

function arrivalOf(opening: SpaceOpening): AppNavigationResult {
  return opening === SPACE_OPENING.failed
    ? { ok: false, error: "That space did not open.", reason: "resolve_failed" }
    : { ok: true };
}

async function applyDestination(destination: AppDestination): Promise<AppNavigationResult> {
  const intent = beginNavigation();
  const state = getState();
  switch (destination.kind) {
    case APP_DESTINATION_KIND.home:
      if (destination.newChatSpaceId === undefined) return arrivalOf(await openMainSpace());
      goToNewSessionHome(destination.newChatSpaceId);
      setState({ newChatOpen: true });
      return { ok: true };
    case APP_DESTINATION_KIND.session:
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
        destination.turn.kind === SESSION_DESTINATION_TURN.latest
          ? undefined
          : { around: destination.turn.turn_id, focusMessageId: destination.turn.turn_id }
      );
      return { ok: true };
    case APP_DESTINATION_KIND.settings:
      state.openPanel({
        panel: "settings",
        tab: destination.tab.kind === SETTINGS_DESTINATION_TAB.tab ? destination.tab.tab_id : null
      });
      return { ok: true };
    case APP_DESTINATION_KIND.automation:
      if (
        destination.target.kind === AUTOMATION_DESTINATION.automation &&
        !automationsRemote
          .get()
          ?.some((automation) => automation.task_id === taskIdOf(destination.target))
      ) {
        return {
          ok: false,
          error: "That automation is no longer available.",
          reason: "unavailable"
        };
      }
      if (destination.target.kind === AUTOMATION_DESTINATION.automation)
        await openAutomationTarget(destination.target.task_id);
      else await enterPanel(WORKSPACE_ROUTES.automations.home);
      return { ok: true };
    case APP_DESTINATION_KIND.task:
      openTaskPeek(destination.item_id, null, destination.file ?? null);
      return { ok: true };
    case APP_DESTINATION_KIND.memory:
      await enterPanel(
        memoryOpen(
          destination.target.kind === MEMORY_DESTINATION.page ? destination.target.path : null
        )
      );
      return { ok: true };
    case APP_DESTINATION_KIND.space:
      if (!state.spaces.recordsById[destination.space_id]) {
        return { ok: false, error: "That space is no longer available.", reason: "unavailable" };
      }
      return arrivalOf(await openSpace(destination.space_id));
  }
}

const taskIdOf = (
  target: Extract<AppDestination, { kind: "automation" }>["target"]
): string | undefined =>
  target.kind === AUTOMATION_DESTINATION.automation ? target.task_id : undefined;

function knownSessionIdIn(state: State, sessionId: string): boolean {
  return (
    state.sessions.some((session) => session.session_id === sessionId) ||
    Object.values(state.backgroundAgents.rows).some((agent) => agent.childSessionId === sessionId)
  );
}

function isKnownSessionId(sessionId: string): boolean {
  return knownSessionIdIn(getState(), sessionId);
}

function spaceOfSession(sessionId: string): string | null | undefined {
  const session = sessionById(getState().sessions, sessionId);
  return session === undefined ? undefined : spaceIdOf(session.space);
}

export function recordCurrentDestination(): void {
  const now = currentDestination();
  rememberReloadPlace(now.kind === APP_DESTINATION_KIND.session ? now.session_id : undefined);
  const current = appHistory.current;
  if (current && sameDestination(current, now)) return;
  if (current && replacesHistoryEntry(current, now, spaceOfSession)) {
    appHistory.replaceCurrent(now);
    publishHistory();
    return;
  }
  appHistory.push(now);
  publishHistory();
}

const MOVEMENT = { back: "back", forward: "forward" } as const;
type Movement = (typeof MOVEMENT)[keyof typeof MOVEMENT];

async function step(movement: Movement): Promise<void> {
  const target = movement === MOVEMENT.back ? appHistory.back() : appHistory.forward();
  if (!target) return;
  const result = await applyAppDestination(target);
  if (!result.ok) {
    if (result.reason === APP_NAVIGATION_FAILURE_REASON.unavailable) await step(movement);
    else {
      if (movement === MOVEMENT.back) appHistory.forward();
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
}

export function navigateNewChat(spaceId: string | null = null): Promise<void> {
  return guarded(() => {
    goToNewSessionHome(spaceId);
    setState({ newChatOpen: true });
  });
}

export function navigateHome(): Promise<void> {
  return guarded(() => openMainSpace());
}

export function navigateToSession(
  sessionId: string,
  historyOptions?: LoadHistoryOptions
): Promise<void> {
  return guarded(() => switchSession(sessionId, historyOptions));
}

export function navigateToMessage(
  sessionId: string,
  messageId: string,
  rowId?: string
): Promise<void> {
  return guarded(() => {
    const state = getState();
    const loaded =
      state.currentSessionId === sessionId &&
      state.order.some((id) => (state.messages.get(id)?.sourceMessageId ?? id) === messageId);
    if (loaded) {
      focusMessageInChat(sessionId, messageId, { rowId });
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
      const historyOptions =
        source.turn.kind === SOURCE_TURN.whole_chat
          ? undefined
          : { around: source.turn.turn_id, focusMessageId: source.turn.turn_id };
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
      options ? {} : { around: run.turn_id, focusMessageId: run.turn_id }
    );
    if (options && getState().currentSessionId === run.session_id) {
      jumpToLatest("instant");
    }
  });
}

export function navigateToSpace(key: string): Promise<void> {
  return guarded(() => openSpace(key));
}

export function navigateToTaskHome(task: Pick<SpaceTask, "space" | "home_chat">): Promise<void> {
  if (task.space.kind === TASK_SPACE.space) return navigateToSpace(task.space.space_id);
  if (task.home_chat.kind === HOME_CHAT.chat) return navigateToSession(task.home_chat.session_id);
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
