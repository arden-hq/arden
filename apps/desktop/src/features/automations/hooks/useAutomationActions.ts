import { useRef } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { stopTargetOf } from "@/features/automations/components/automationDetailModel";
import {
  createAutomation,
  deleteAutomation,
  resetAutomationSetting,
  runAutomation,
  toggleAutomation,
  updateAutomation
} from "@/actions/automations";
import type { Automation } from "@/api/types";
import { type SystemAutomationSetting } from "@arden-hq/protocol/automations";
import type { ChatApprovalMode } from "@arden-hq/protocol/chat";
import { cancelRun } from "@/api/chat";
import {
  buildCreatePayload,
  buildPayload,
  type FormState
} from "@/features/automations/lib/schedule";
import { runtimeTriggersOnly } from "@/domain/automation/triggerSchedule";
import { reportActionFailure } from "@/lib/format/actionFailure";

export const BUSY_ACTION = {
  create: "create",
  delete: "delete",
  reset: "reset",
  run: "run",
  stop: "stop",
  toggle: "toggle"
} as const;
export type BusyAction = (typeof BUSY_ACTION)[keyof typeof BUSY_ACTION];

export interface AutomationActionsContext {
  readonly mutable: boolean;
  readonly existing: boolean;
  readonly automation: Automation | null;
  readonly taskId: string | null;
  readonly form: FormState;
  readonly valid: boolean;
  readonly setup: FormState["setup"];
  readonly sharedChat: boolean;
  readonly draftMode: ChatApprovalMode;
  readonly unsaved: boolean;
  readonly running: boolean;
  readonly canStop: boolean;
  readonly stopSent: boolean;
  readonly stopTarget: ReturnType<typeof stopTargetOf>;
  readonly busy: BusyAction | null | undefined;
  readonly actions: ReturnType<typeof useMutationState<BusyAction>>;
  readonly saves: ReturnType<typeof useMutationState>;
  readonly updateFormFields: (patch: Partial<FormState>) => void;
  readonly markSaved: (automation: Automation) => void;
  readonly revert: () => void;
  readonly onDirtyChange: ((dirty: boolean) => void) | undefined;
  readonly onCreated: (automation: Automation) => void;
  readonly onDeleted: (() => void) | undefined;
  readonly setStopSent: (sent: boolean) => void;
  readonly setDeleteConfirmOpen: (open: boolean) => void;
}

export function useAutomationActions(context: AutomationActionsContext): {
  persist: (patch: Partial<FormState>) => Promise<boolean>;
  create: () => Promise<void>;
  toggle: () => Promise<void>;
  run: () => Promise<void>;
  stop: () => Promise<void>;
  reset: (setting: SystemAutomationSetting) => Promise<void>;
  remove: () => Promise<void>;
} {
  const {
    mutable,
    existing,
    automation,
    taskId,
    form,
    valid,
    setup,
    sharedChat,
    draftMode,
    unsaved,
    running,
    canStop,
    stopSent,
    stopTarget,
    busy,
    actions,
    saves,
    updateFormFields,
    markSaved,
    revert,
    onDirtyChange,
    onCreated,
    onDeleted,
    setStopSent,
    setDeleteConfirmOpen
  } = context;
  const { fail: setMutationError, reset: clearMutationError } = actions;
  const saveSeq = useRef(0);
  const persist = async (patch: Partial<FormState>): Promise<boolean> => {
    clearMutationError();
    const next = { ...form, ...patch };
    updateFormFields(patch);
    if (!mutable || !taskId || !existing) return true;
    const seq = ++saveSeq.current;
    if (next.prompt.trim().length === 0 || !runtimeTriggersOnly(next.schedule)) {
      revert();
      setMutationError("Couldn’t save changes: an automation needs instructions and a trigger.");
      return false;
    }
    const outdated = { failed: false };
    const saved = await saves.run(
      async () => {
        try {
          const updated = await updateAutomation(taskId, buildPayload(next));
          if (seq === saveSeq.current) markSaved(updated);
        } catch (error) {
          if (seq !== saveSeq.current) {
            outdated.failed = true;
            return;
          }
          revert();
          throw error;
        }
      },
      {
        describe: (error) => `Couldn’t save changes. ${reportActionFailure("save changes", error)}`,
        onError: setMutationError
      }
    );
    return saved && !outdated.failed;
  };

  const create = async () => {
    if (!mutable || busy || !valid || setup === null) return;
    const payload = {
      ...buildCreatePayload(form, setup),
      ...(sharedChat ? {} : { approval_mode: draftMode })
    };
    await actions.runAs(
      "create",
      async () => {
        const created = await createAutomation(payload);
        onDirtyChange?.(false);
        onCreated(created);
      },
      (error) => `Couldn’t create automation. ${reportActionFailure("create automation", error)}`
    );
  };

  const toggle = async () => {
    if (!mutable || !taskId || busy || unsaved) return;
    await actions.runAs(
      "toggle",
      async () => {
        await toggleAutomation(taskId);
      },
      (error) => `Couldn’t update automation. ${reportActionFailure("update automation", error)}`
    );
  };

  const run = async () => {
    if (!mutable || !taskId || busy || unsaved || !automation?.enabled || running) return;
    await actions.runAs(
      "run",
      async () => {
        await runAutomation(taskId);
      },
      (error) => `Couldn’t start this run. ${reportActionFailure("start this run", error)}`
    );
  };

  const stop = async () => {
    if (!canStop || stopSent || busy || stopTarget === null) return;
    await actions.runAs(
      "stop",
      async () => {
        await cancelRun(stopTarget.runId, stopTarget.sessionId);
        setStopSent(true);
      },
      (error) => `Couldn’t stop this run. ${reportActionFailure("stop this run", error)}`
    );
  };

  const reset = async (setting: SystemAutomationSetting) => {
    if (!mutable || !taskId || busy || unsaved) return;
    await actions.runAs(
      "reset",
      async () => {
        markSaved(await resetAutomationSetting(taskId, setting));
      },
      (error) => `Couldn’t reset this setting. ${reportActionFailure("reset this setting", error)}`
    );
  };

  const remove = async () => {
    if (!mutable || !taskId || busy) return;
    await actions.runAs(
      "delete",
      async () => {
        await deleteAutomation(taskId);
        setDeleteConfirmOpen(false);
        onDirtyChange?.(false);
        onDeleted?.();
      },
      (error) => `Couldn’t delete automation. ${reportActionFailure("delete automation", error)}`
    );
  };
  return { persist, create, toggle, run, stop, reset, remove };
}
