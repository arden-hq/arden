import {
  automationPermissionChat,
  type SystemAutomationSetting
} from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { DEFAULT_APPROVAL_MODE, type SessionPermission } from "@arden-hq/protocol/permissions";
import { useCallback, useMemo, useRef, useState } from "react";
import {
  createAutomation,
  deleteAutomation,
  generateAutomationDescription,
  resetAutomationSetting,
  runAutomation,
  toggleAutomation,
  updateAutomation
} from "@/actions/automations";
import { listAutomationRunsApi } from "@/api/automations";
import { cancelRun } from "@/api/chat";
import { getSessionPermission, setSessionPermission } from "@/api/permissions";
import type { Automation, AutomationRun, SessionListItem } from "@/api/types";
import type { ContextMenuPosition } from "@/components/ui/ContextMenu";
import {
  descriptionText,
  lastRunAt,
  runningSince,
  waitingOn
} from "@/domain/automation/automationFacts";
import { automationChatId } from "@/domain/automation/automationFilters";
import {
  foldSkips,
  runChatRunId,
  runChatSessionId,
  runTitleOf
} from "@/features/automations/lib/automationRuns";
import {
  buildCreatePayload,
  buildPayload,
  emptyForm,
  followsChatModel,
  formFromAutomation,
  formFromPreset,
  type FormState
} from "@/features/automations/lib/schedule";
import type { AutomationPreset } from "@/features/automations/lib/templates";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { usePermissionsRevision } from "@/hooks/usePermissionsRevision";
import { useMutationState } from "@/hooks/useMutationState";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { userErrorText } from "@/lib/format/userErrorText";
import { copyLinkEntry } from "@/lib/menu/menuEntries";
import type { MenuEntry } from "@/lib/menu/model";
import { HOLD } from "@/lib/motion/tokens";
import { automationPlanHold, resetPhrase } from "@/lib/planLimits";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { useLatest } from "@/lib/react/useLatest";
import { useMirror } from "@/lib/react/useMirror";
import { useSubscription } from "@/lib/react/useSubscription";
import { useTimeout } from "@/lib/react/useTimeout";
import { usePlanLimitsStore } from "@/stores/plan-limits";
import { sessionById } from "@/stores/session-sets";

export type DetailSeed =
  | { kind: "existing"; automation: Automation }
  | { kind: "draft"; preset: AutomationPreset | null };

export type BusyAction = "create" | "delete" | "reset" | "run" | "stop" | "toggle";

type DescriptionState =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

const NO_RUNS: AutomationRun[] = [];
const cloneForm = (f: FormState): FormState => ({ ...f, schedule: { ...f.schedule } });

async function readLedger(taskId: string, limit: number) {
  try {
    return { taskId, runs: await listAutomationRunsApi(taskId, limit), error: null };
  } catch (error) {
    return { taskId, runs: [], error: userErrorText(error, "Couldn’t load recent runs.") };
  }
}

export function useAutomationDetail({
  seed,
  mutable,
  sessions,
  openLatestRun,
  onLatestRunConsumed,
  onDirtyChange,
  onCreated,
  onDeleted,
  onOpenRun,
  openRunChat,
  onRunsRead
}: {
  seed: DetailSeed;
  mutable: boolean;
  sessions: readonly SessionListItem[];
  openLatestRun: boolean;
  onLatestRunConsumed?: (() => void) | undefined;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onCreated: (automation: Automation) => void;
  onDeleted?: (() => void) | undefined;
  onOpenRun?: ((run: AutomationRun, runTitle: string) => void) | undefined;
  openRunChat?: ((sessionId: string) => void) | undefined;
  onRunsRead?: ((runs: AutomationRun[] | null) => void) | undefined;
}): {
  form: FormState;
  dirty: boolean;
  unsaved: boolean;
  valid: boolean;
  saving: boolean;
  busy: BusyAction | null | undefined;
  mutationError: string | null;
  descriptionState: DescriptionState;
  draftMode: ChatApprovalMode;
  setDraftMode: (mode: ChatApprovalMode) => void;
  permission: SessionPermission | null;
  permissionSaving: boolean;
  changeMode: (next: ChatApprovalMode) => Promise<void>;
  runs: AutomationRun[] | null;
  runsError: string | null;
  ledger: ReturnType<typeof foldSkips>;
  hiddenActivity: number;
  showAllActivity: () => void;
  retryLedger: () => void;
  running: boolean;
  runCompleted: boolean;
  stopSent: boolean;
  canStop: boolean;
  planHold: string | undefined;
  deleteConfirmOpen: boolean;
  setDeleteConfirmOpen: (open: boolean) => void;
  updateForm: (patch: Partial<FormState>) => void;
  replaceForm: (next: FormState) => void;
  persist: (patch: Partial<FormState>) => Promise<boolean>;
  create: () => Promise<void>;
  toggle: () => Promise<void>;
  run: () => Promise<void>;
  stop: () => Promise<void>;
  reset: (setting: SystemAutomationSetting) => Promise<void>;
  remove: () => Promise<void>;
  runContextMenu: (ContextMenuPosition & { run: AutomationRun; runTitle: string }) | null;
  closeRunContextMenu: () => void;
  runContextEntries: MenuEntry[];
  openRunContextMenu: (
    targetRun: AutomationRun,
    runTitle: string,
    pos: ContextMenuPosition
  ) => void;
  openRunDestination: (targetRun: AutomationRun, runTitle: string) => void;
} {
  const automation = seed.kind === "existing" ? seed.automation : null;
  const taskId = automation?.task_id ?? null;

  const [forms, setForms] = useState(() => {
    let seeded: FormState;
    if (seed.kind === "existing") seeded = formFromAutomation(seed.automation);
    else if (seed.preset) seeded = formFromPreset(seed.preset);
    else seeded = emptyForm();
    return { form: seeded, saved: cloneForm(seeded) };
  });
  const { form, saved } = forms;
  const dirty = useMemo(
    () => JSON.stringify(buildPayload(form)) !== JSON.stringify(buildPayload(saved)),
    [form, saved]
  );

  const [descriptionState, setDescriptionState] = useState<DescriptionState>(
    automation && descriptionText(automation.description) !== null ? "ready" : "idle"
  );
  const descReqTaskRef = useRef<string | null>(null);
  const activeTaskRef = useLatest(taskId);
  const describedKey = JSON.stringify([
    taskId,
    automation ? descriptionText(automation.description) : null
  ]);
  const [seenDescKey, setSeenDescKey] = useState(describedKey);
  if (seenDescKey !== describedKey) {
    setSeenDescKey(describedKey);
    setDescriptionState(
      automation && descriptionText(automation.description) !== null ? "ready" : "idle"
    );
  }

  useAsyncWork(() => {
    if (
      !mutable ||
      !taskId ||
      seed.kind !== "existing" ||
      form.description ||
      descReqTaskRef.current === taskId
    )
      return;
    descReqTaskRef.current = taskId;
    setDescriptionState("loading");
    return generateAutomationDescription(taskId)
      .then((updated) => {
        if (activeTaskRef.current !== taskId) return;
        const text = descriptionText(updated.description);
        setForms((c) => ({
          form: { ...c.form, description: text },
          saved: { ...c.saved, description: text }
        }));
        setDescriptionState(text === null ? "error" : "ready");
      })
      .catch(() => {
        if (activeTaskRef.current === taskId) setDescriptionState("error");
      });
  }, [activeTaskRef, form.description, mutable, seed.kind, taskId]);

  const [draftMode, setDraftMode] = useState<ChatApprovalMode>("ask");
  const actions = useMutationState<BusyAction>();
  const saves = useMutationState();
  const permMutation = useMutationState();
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [stopSent, setStopSent] = useState(false);
  const [runCompleted, setRunCompleted] = useState(false);
  const saveSeq = useRef(0);

  const busy = actions.busyKey;
  const saving = saves.busy;
  const unsaved = dirty && !saving;
  const valid = form.prompt.trim().length > 0;
  const running = automation !== null && runningSince(automation) !== null;
  const waiting = automation !== null && waitingOn(automation) !== null;
  const sharedChat = followsChatModel(form.setup);

  const runningChanged = useDepsChanged([running]);
  if (runningChanged) {
    setRunCompleted(!running);
    if (!running) setStopSent(false);
  }
  useTimeout(() => setRunCompleted(false), runCompleted ? HOLD.acknowledge * 1000 : null, {
    restartOn: [running]
  });

  useMirror(unsaved, (d) => onDirtyChange?.(d), { restartOn: [onDirtyChange] });
  useSubscription(() => () => onDirtyChange?.(false), [onDirtyChange]);

  const permissionsRevision = usePermissionsRevision();
  let permissionChatId: string | null = null;
  if (automation) permissionChatId = automationPermissionChat(automation);
  else if (sharedChat && form.setup?.chat.kind === "yours")
    permissionChatId = form.setup.chat.session_id;
  const [loadedPerm, setLoadedPerm] = useState<{
    chat: string;
    permission: SessionPermission;
  } | null>(null);
  const permission =
    loadedPerm && loadedPerm.chat === permissionChatId ? loadedPerm.permission : null;

  useAsyncWork(
    (signal) => {
      if (!permissionChatId) return;
      return getSessionPermission(permissionChatId)
        .then((value) => {
          if (!signal.aborted) setLoadedPerm({ chat: permissionChatId, permission: value });
        })
        .catch(() => {
          if (signal.aborted) return;
          setLoadedPerm(null);
          actions.fail("Couldn’t load permissions.");
        });
    },
    [permissionChatId, actions.fail, permissionsRevision]
  );

  const changeMode = async (next: ChatApprovalMode) => {
    if (!permissionChatId || permission?.kind !== "chat" || permMutation.busy) return;
    setLoadedPerm({ chat: permissionChatId, permission: { ...permission, approval_mode: next } });
    await permMutation.run(
      async () => {
        try {
          setLoadedPerm({
            chat: permissionChatId,
            permission: await setSessionPermission(permissionChatId, next)
          });
        } catch (error) {
          setLoadedPerm({ chat: permissionChatId, permission });
          throw error;
        }
      },
      {
        describe: (error) =>
          `Couldn’t update permissions. ${reportActionFailure("change Automation approval mode", error, { context: { executionId: permissionChatId, next } })}`,
        onError: actions.fail
      }
    );
  };

  const [ledgerRead, setLedgerRead] = useState<{
    taskId: string;
    runs: AutomationRun[];
    error: string | null;
  } | null>(null);
  const [allShownFor, setAllShownFor] = useState<string | null>(null);
  const curLedger = ledgerRead?.taskId === taskId ? ledgerRead : null;
  const runs = curLedger?.runs ?? null;
  const runsError = curLedger?.error ?? null;
  const allShown = taskId !== null && allShownFor === taskId;
  const ledgerLimit = allShown ? 200 : 50;

  useAsyncWork(
    (signal) => {
      if (!taskId) return;
      return readLedger(taskId, ledgerLimit).then((next) => {
        if (!signal.aborted) setLedgerRead(next);
      });
    },
    [
      automation ? lastRunAt(automation) : null,
      automation ? runningSince(automation) : null,
      ledgerLimit,
      taskId
    ]
  );

  const activity = useMemo(() => foldSkips(runs ?? NO_RUNS), [runs]);
  const ledger = allShown ? activity : activity.slice(0, 5);
  useMirror(runs, (read) => onRunsRead?.(read), { restartOn: [onRunsRead] });

  const liveRun = runs?.find((r) => r.status === "running") ?? null;
  const liveRunId = liveRun ? runChatRunId(liveRun) : null;
  const liveSessionId =
    (liveRun ? runChatSessionId(liveRun) : null) ??
    (automation ? automationChatId(automation) : null);
  let stopTarget: { runId: string; sessionId: null } | { runId: null; sessionId: string } | null =
    null;
  if (liveRunId) stopTarget = { runId: liveRunId, sessionId: null };
  else if (liveSessionId) stopTarget = { runId: null, sessionId: liveSessionId };
  const canStop = running && !waiting && mutable && stopTarget !== null;

  const markSaved = (updated: Automation) => {
    const next = formFromAutomation(updated);
    setForms({ form: next, saved: cloneForm(next) });
    setDescriptionState(descriptionText(updated.description) === null ? "error" : "ready");
  };
  const revert = () => setForms((c) => ({ ...c, form: cloneForm(c.saved) }));

  const updateForm = (patch: Partial<FormState>) => {
    actions.reset();
    setForms((c) => ({ ...c, form: { ...c.form, ...patch } }));
  };
  const replaceForm = (next: FormState) => {
    actions.reset();
    setForms((c) => ({ ...c, form: next }));
  };

  const persist = async (patch: Partial<FormState>): Promise<boolean> => {
    actions.reset();
    const next = { ...form, ...patch };
    setForms((c) => ({ ...c, form: next }));
    if (!mutable || !taskId || seed.kind !== "existing") return true;
    const seq = ++saveSeq.current;
    if (next.prompt.trim().length === 0) {
      revert();
      actions.fail("Couldn’t save changes: an automation needs instructions and a trigger.");
      return false;
    }
    let staleFail = false;
    const savedOk = await saves.run(
      async () => {
        try {
          const updated = await updateAutomation(taskId, buildPayload(next));
          if (seq === saveSeq.current) markSaved(updated);
        } catch (error) {
          if (seq !== saveSeq.current) {
            staleFail = true;
            return;
          }
          revert();
          throw error;
        }
      },
      {
        describe: (error) => `Couldn’t save changes. ${reportActionFailure("save changes", error)}`,
        onError: actions.fail
      }
    );
    return savedOk && !staleFail;
  };

  const runAction = (
    key: BusyAction,
    guard: boolean,
    verb: string,
    fn: () => Promise<void>
  ): Promise<void> => {
    if (!guard || busy) return Promise.resolve();
    return actions
      .runAs(key, fn, (error) => `Couldn’t ${verb}. ${reportActionFailure(verb, error)}`)
      .then(() => undefined);
  };

  const create = () => {
    const currentSetup = form.setup;
    return runAction(
      "create",
      mutable && valid && currentSetup !== null,
      "create automation",
      async () => {
        if (!currentSetup) return;
        const created = await createAutomation(
          buildCreatePayload(form, currentSetup, sharedChat ? DEFAULT_APPROVAL_MODE : draftMode)
        );
        onDirtyChange?.(false);
        onCreated(created);
      }
    );
  };
  const toggle = () =>
    runAction("toggle", mutable && taskId !== null && !unsaved, "update automation", async () => {
      if (taskId) await toggleAutomation(taskId);
    });
  const run = () =>
    runAction(
      "run",
      mutable && taskId !== null && !unsaved && Boolean(automation?.enabled) && !running,
      "start this run",
      async () => {
        if (taskId) await runAutomation(taskId);
      }
    );
  const stop = () =>
    runAction("stop", canStop && !stopSent && stopTarget !== null, "stop this run", async () => {
      if (!stopTarget) return;
      await cancelRun(stopTarget.runId, stopTarget.sessionId);
      setStopSent(true);
    });
  const reset = (setting: SystemAutomationSetting) =>
    runAction("reset", mutable && taskId !== null && !unsaved, "reset this setting", async () => {
      if (taskId) markSaved(await resetAutomationSetting(taskId, setting));
    });
  const remove = () =>
    runAction("delete", mutable && taskId !== null, "delete automation", async () => {
      if (!taskId) return;
      await deleteAutomation(taskId);
      setDeleteConfirmOpen(false);
      onDirtyChange?.(false);
      onDeleted?.();
    });

  const [runContextMenu, setRunContextMenu] = useState<
    (ContextMenuPosition & { run: AutomationRun; runTitle: string }) | null
  >(null);

  const openRunDestination = useCallback(
    (targetRun: AutomationRun, runTitle: string) => {
      const chatId = runChatSessionId(targetRun);
      if (chatId !== null && openRunChat) openRunChat(chatId);
      else onOpenRun?.(targetRun, runTitle);
    },
    [onOpenRun, openRunChat]
  );

  useMirror(
    openLatestRun ? runs : null,
    (latest) => {
      if (latest === null) return;
      onLatestRunConsumed?.();
      const first = latest[0];
      if (first) openRunDestination(first, runTitleOf(first.started_at));
    },
    { restartOn: [onLatestRunConsumed, openRunDestination] }
  );

  const runContextEntries = useMemo<MenuEntry[]>(() => {
    if (!runContextMenu) return [];
    const { run: menuRun, runTitle } = runContextMenu;
    const sessionId = runChatSessionId(menuRun);
    const chatRunId = runChatRunId(menuRun);
    const publicRef = sessionId ? (sessionById(sessions, sessionId)?.public_ref ?? null) : null;
    return [
      ...(sessionId && openRunChat
        ? [{ id: "open-channel", label: "Open chat", run: () => openRunChat(sessionId) }]
        : []),
      ...(onOpenRun
        ? [{ id: "open-result", label: "Open result", run: () => onOpenRun(menuRun, runTitle) }]
        : []),
      ...(publicRef !== null
        ? [
            { id: "divider:copy", type: "separator" as const },
            copyLinkEntry({ kind: "session", session_ref: publicRef })
          ]
        : []),
      ...(menuRun.status === "running" && (chatRunId || sessionId)
        ? [
            { id: "divider:stop", type: "separator" as const },
            {
              id: "stop",
              label: "Stop",
              disabled: !mutable,
              run: () => {
                cancelRun(chatRunId, sessionId).catch((error) =>
                  actions.fail(
                    `Couldn’t stop this run. ${reportActionFailure("stop this run", error)}`
                  )
                );
              }
            }
          ]
        : [])
    ];
  }, [actions, mutable, onOpenRun, openRunChat, runContextMenu, sessions]);

  const plan = usePlanLimitsStore((s) => s.report?.plans[0]);
  const planSettings = usePlanLimitsStore((s) => s.settings);
  const now = useTimeTicker(60_000);
  const holdUntil = taskId ? automationPlanHold(plan, planSettings, taskId, now) : undefined;
  const planHold = holdUntil === undefined ? undefined : resetPhrase(holdUntil, now);

  return {
    form,
    dirty,
    unsaved,
    valid,
    saving,
    busy,
    mutationError: actions.error,
    descriptionState,
    draftMode,
    setDraftMode,
    permission,
    permissionSaving: permMutation.busy,
    changeMode,
    runs,
    runsError,
    ledger,
    hiddenActivity: activity.length - ledger.length,
    showAllActivity: () => setAllShownFor(taskId),
    retryLedger: () => {
      if (!taskId) return;
      setLedgerRead((p) => (p?.taskId === taskId ? { ...p, error: null } : p));
      void readLedger(taskId, ledgerLimit).then(setLedgerRead);
    },
    running,
    runCompleted,
    stopSent,
    canStop,
    planHold,
    deleteConfirmOpen,
    setDeleteConfirmOpen,
    updateForm,
    replaceForm,
    persist,
    create,
    toggle,
    run,
    stop,
    reset,
    remove,
    runContextMenu,
    closeRunContextMenu: () => setRunContextMenu(null),
    runContextEntries,
    openRunContextMenu: (targetRun: AutomationRun, runTitle: string, pos: ContextMenuPosition) => {
      if (onOpenRun || (runChatSessionId(targetRun) && openRunChat))
        setRunContextMenu({ run: targetRun, runTitle, ...pos });
    },
    openRunDestination
  };
}
