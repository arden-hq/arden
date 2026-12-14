import { create } from "zustand";
import type { PlanLimitsReport, PlanWindow } from "@arden-hq/protocol/runs";
import {
  LIMIT_SETTINGS_CHANGE,
  type LimitSettingsChange,
  type LimitSettingsPatch,
  type LimitSettingsWire
} from "@arden-hq/protocol/settings";
import { getLimitSettingsApi, getPlanLimitsApi, updateLimitSettingsApi } from "@/api/limits";
import { readStored, writeStored } from "@/lib/data/storage";
import { after, type Cancel } from "@/lib/dom/schedule";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { decodeClosedLowLimitNotes, type ClosedLowLimitNotes } from "@/lib/planLimits";
import { showNotice } from "@/lib/toast/toast";

interface PlanLimitsState {
  readonly report: PlanLimitsReport | null;
  readonly reportFailed: boolean;
  readonly settings: LimitSettingsWire | null;
  readonly closedLowNotes: ClosedLowLimitNotes;
}

const CLOSED_LOW_NOTES_KEY = "arden.desktop.closedLimitNotes";

export function loadClosedLowLimitNotes(now: number = Date.now()): ClosedLowLimitNotes {
  return readStored(CLOSED_LOW_NOTES_KEY, (value) => decodeClosedLowLimitNotes(value, now)) ?? {};
}

export const usePlanLimitsStore = create<PlanLimitsState>(() => ({
  report: null,
  reportFailed: false,
  settings: null,
  closedLowNotes: loadClosedLowLimitNotes()
}));

export function closeLowLimitNote(
  window: Pick<PlanWindow, "window_seconds" | "resets_at">,
  now: number = Date.now()
): void {
  const active = decodeClosedLowLimitNotes(usePlanLimitsStore.getState().closedLowNotes, now) ?? {};
  const next: ClosedLowLimitNotes = { ...active, [window.window_seconds]: window.resets_at };
  usePlanLimitsStore.setState({ closedLowNotes: next });
  writeStored(CLOSED_LOW_NOTES_KEY, next);
}

export async function refreshPlanLimits(): Promise<void> {
  const [report, settings] = await Promise.allSettled([getPlanLimitsApi(), getLimitSettingsApi()]);
  usePlanLimitsStore.setState((state) => ({
    report: report.status === "fulfilled" ? report.value : state.report,
    reportFailed: report.status === "rejected",
    settings: settings.status === "fulfilled" ? settings.value : state.settings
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

type PlanLimitsEdit = Partial<Pick<LimitSettingsWire, "arden_limit" | "background_limit">>;

function editChanges(edit: PlanLimitsEdit): LimitSettingsPatch {
  const changes: LimitSettingsChange[] = [];
  if (edit.arden_limit !== undefined)
    changes.push({ kind: LIMIT_SETTINGS_CHANGE.ardenLimit, value: edit.arden_limit });
  if (edit.background_limit !== undefined)
    changes.push({ kind: LIMIT_SETTINGS_CHANGE.backgroundLimit, value: edit.background_limit });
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
