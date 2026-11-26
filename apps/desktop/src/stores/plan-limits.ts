import { create } from "zustand";
import type { PlanLimitsReport } from "@arden-hq/protocol/runs";
import {
  LIMIT_SETTINGS_CHANGE,
  type LimitSettings,
  type LimitSettingsChange,
  type LimitSettingsPatch
} from "@arden-hq/protocol/settings";
import { getLimitSettingsApi, getPlanLimitsApi, updateLimitSettingsApi } from "@/api/limits";
import { readStoredText, writeStoredText } from "@/lib/data/storage";
import { after, type Cancel } from "@/lib/dom/schedule";
import { startVisiblePoll } from "@/lib/dom/visiblePoll";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { showNotice } from "@/lib/toast/toast";
import { PROMISE_SETTLED_STATUS } from "@/lib/desktop/bridgeValues";

interface PlanLimitsState {
  readonly report: PlanLimitsReport | null;
  readonly reportFailed: boolean;
  readonly settings: LimitSettings | null;
  readonly closedLowNote: string | null;
}

const CLOSED_LOW_NOTE_KEY = "arden.desktop.closedLimitNote";

export const usePlanLimitsStore = create<PlanLimitsState>(() => ({
  report: null,
  reportFailed: false,
  settings: null,
  closedLowNote: readStoredText(CLOSED_LOW_NOTE_KEY) ?? null
}));

export function closeLowLimitNote(resetsAt: string): void {
  usePlanLimitsStore.setState({ closedLowNote: resetsAt });
  writeStoredText(CLOSED_LOW_NOTE_KEY, resetsAt);
}

async function refreshPlanLimits(): Promise<void> {
  const [report, settings] = await Promise.allSettled([getPlanLimitsApi(), getLimitSettingsApi()]);
  usePlanLimitsStore.setState((state) => ({
    report: report.status === PROMISE_SETTLED_STATUS.fulfilled ? report.value : state.report,
    reportFailed: report.status === PROMISE_SETTLED_STATUS.rejected,
    settings: settings.status === PROMISE_SETTLED_STATUS.fulfilled ? settings.value : state.settings
  }));
}

export async function updatePlanLimits(patch: LimitSettingsPatch): Promise<void> {
  try {
    const settings = await updateLimitSettingsApi(patch);
    usePlanLimitsStore.setState({ settings });
  } catch (error) {
    showNotice(
      {
        title: "Couldn’t save the limit",
        detail: reportActionFailure("save plan limits", error, { context: { patch } }),
        status: { word: "failed", tone: "danger" }
      },
      "plan-limits-fail"
    );
  }
  void refreshPlanLimits();
}

const EDIT_SETTLE_MS = 400;
let pendingEdit: PlanLimitsEdit = {};
let cancelEdit: Cancel | undefined;

type PlanLimitsEdit = Partial<Pick<LimitSettings, "ardenLimit" | "backgroundLimit">>;

function editChanges(edit: PlanLimitsEdit): LimitSettingsPatch {
  const changes: LimitSettingsChange[] = [];
  if (edit.ardenLimit !== undefined)
    changes.push({ kind: LIMIT_SETTINGS_CHANGE.ardenLimit, value: edit.ardenLimit });
  if (edit.backgroundLimit !== undefined)
    changes.push({ kind: LIMIT_SETTINGS_CHANGE.backgroundLimit, value: edit.backgroundLimit });
  return changes;
}

export function editPlanLimits(patch: PlanLimitsEdit): void {
  usePlanLimitsStore.setState((state) =>
    state.settings === null ? {} : { settings: { ...state.settings, ...patch } }
  );
  pendingEdit = { ...pendingEdit, ...patch };
  cancelEdit?.();
  cancelEdit = after(EDIT_SETTLE_MS, () => {
    const edit = pendingEdit;
    pendingEdit = {};
    void updatePlanLimits(editChanges(edit));
  });
}

const POLL_MS = 60_000;

export function startPlanLimitsPolling(): () => void {
  return startVisiblePoll({ run: () => void refreshPlanLimits(), everyMs: POLL_MS });
}
