import type { ValueTable } from "@/lib/valueTable";
import { useMemo, useRef, useState } from "react";
import { useLatest } from "@/lib/react/useLatest";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import type { Automation } from "@/api/types";
import type { AutomationPreset } from "@/features/automations/lib/templates";
import { descriptionText } from "@/domain/automation/automationFacts";
import { generateAutomationDescription } from "@/actions/automations";
import {
  buildPayload,
  emptyForm,
  formFromAutomation,
  formFromPreset,
  type FormState
} from "@/features/automations/lib/schedule";
import { LOAD_PHASE } from "@/lib/data/loadView";

export type DetailSeed =
  | { kind: "existing"; automation: Automation }
  | { kind: "draft"; preset: AutomationPreset | null };

export const DETAIL_SEED_KIND: ValueTable<DetailSeed["kind"]> = {
  draft: "draft",
  existing: "existing"
};

type DescriptionState =
  | typeof LOAD_PHASE.idle
  | typeof LOAD_PHASE.loading
  | typeof LOAD_PHASE.ready
  | typeof LOAD_PHASE.error;

export interface AutomationForm {
  readonly form: FormState;
  readonly dirty: boolean;
  readonly descriptionState: DescriptionState;
  readonly update: (patch: Partial<FormState>) => void;
  readonly replace: (next: FormState) => void;
  readonly markSaved: (updated: Automation) => void;
  readonly revert: () => void;
}

function cloneForm(form: FormState): FormState {
  return { ...form, schedule: { ...form.schedule } };
}

function seedForm(seed: DetailSeed): FormState {
  if (seed.kind === DETAIL_SEED_KIND.existing) return formFromAutomation(seed.automation);
  return seed.preset ? formFromPreset(seed.preset) : emptyForm();
}

function samePayload(left: FormState, right: FormState): boolean {
  return JSON.stringify(buildPayload(left)) === JSON.stringify(buildPayload(right));
}

export function useAutomationForm(seed: DetailSeed, mutable: boolean): AutomationForm {
  const automation = seed.kind === DETAIL_SEED_KIND.existing ? seed.automation : null;
  const taskId = automation?.task_id ?? null;
  const [forms, setForms] = useState(() => {
    const seeded = seedForm(seed);
    return { form: seeded, saved: cloneForm(seeded) };
  });
  const [descriptionState, setDescriptionState] = useState<DescriptionState>(
    automation !== null && descriptionText(automation.description) !== null ? "ready" : "idle"
  );
  const descriptionRequestTaskRef = useRef<string | null>(null);
  const descriptionActiveTaskRef = useLatest(taskId);
  const { form, saved } = forms;
  const dirty = useMemo(() => !samePayload(form, saved), [form, saved]);

  const describedKey = JSON.stringify([
    taskId,
    automation === null ? null : descriptionText(automation.description)
  ]);
  const [seenKey, setSeenKey] = useState(describedKey);
  if (seenKey !== describedKey) {
    setSeenKey(describedKey);
    setDescriptionState(
      automation !== null && descriptionText(automation.description) !== null ? "ready" : "idle"
    );
  }

  useAsyncWork(() => {
    if (
      !mutable ||
      !taskId ||
      seed.kind !== DETAIL_SEED_KIND.existing ||
      form.description ||
      descriptionRequestTaskRef.current === taskId
    )
      return;
    descriptionRequestTaskRef.current = taskId;
    setDescriptionState("loading");
    return generateAutomationDescription(taskId)
      .then((updated) => {
        if (descriptionActiveTaskRef.current !== taskId) return;
        setForms((current) => ({
          form: { ...current.form, description: descriptionText(updated.description) },
          saved: { ...current.saved, description: descriptionText(updated.description) }
        }));
        setDescriptionState(descriptionText(updated.description) === null ? "error" : "ready");
      })
      .catch(() => {
        if (descriptionActiveTaskRef.current === taskId) setDescriptionState("error");
      });
  }, [mutable, form.description, seed.kind, taskId, descriptionActiveTaskRef]);

  return {
    form,
    dirty,
    descriptionState,
    update: (patch) => setForms((current) => ({ ...current, form: { ...current.form, ...patch } })),
    replace: (next) => setForms((current) => ({ ...current, form: next })),
    markSaved: (updated) => {
      const next = formFromAutomation(updated);
      setForms({ form: next, saved: cloneForm(next) });
      setDescriptionState(descriptionText(updated.description) === null ? "error" : "ready");
    },
    revert: () => setForms((current) => ({ ...current, form: cloneForm(current.saved) }))
  };
}
