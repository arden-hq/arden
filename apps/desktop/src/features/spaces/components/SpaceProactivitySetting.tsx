import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_PROACTIVITY,
  type SpaceDetail,
  type SpaceProactivity
} from "@arden-hq/protocol/spaces";
import { updateSpaceSettings } from "@/actions/spaces/detail";
import { Section } from "@/components/layout/Layout";
import { InlineError } from "@/components/ui/InlineError";
import { createTabs } from "@/components/ui/Tabs";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useStore } from "@/stores";

const { Tabs: ProactivityTabs, Tab: ProactivityTab } = createTabs<SpaceProactivity>();
const PROACTIVITY_OPTIONS: readonly { readonly value: SpaceProactivity; readonly label: string }[] =
  [
    { value: SPACE_PROACTIVITY.notify, label: "Notify" },
    { value: SPACE_PROACTIVITY.prepare, label: "Prepare" },
    { value: SPACE_PROACTIVITY.act, label: "Act" }
  ];

export function SpaceProactivitySetting({
  detail,
  mutable
}: {
  readonly detail: SpaceDetail;
  readonly mutable: boolean;
}): React.JSX.Element {
  const stored = useStore(
    (state) => state.spaces.recordsById[detail.key]?.proactivity ?? detail.proactivity
  );
  const mutation = useMutationState<"save">();
  const { busy, error } = mutation;

  const pick = (next: SpaceProactivity) => {
    if (!mutable || busy || next === stored) return;
    void mutation.runAs(
      "save",
      () =>
        updateSpaceSettings(detail.key, {
          expected: { kind: SPACE_EXPECTED.latest },
          changes: [{ kind: SPACE_CHANGE.proactivity, proactivity: next }]
        }),
      (cause) =>
        `Couldn’t save proactivity. ${reportActionFailure("save Space proactivity", cause)}`
    );
  };

  return (
    <Section label="When events arrive">
      <ProactivityTabs
        variant="segmented"
        size="sm"
        fill
        label="When events arrive"
        value={stored}
        onChange={pick}
      >
        {PROACTIVITY_OPTIONS.map((option) => (
          <ProactivityTab key={option.value} value={option.value} disabled={!mutable || busy}>
            {option.label}
          </ProactivityTab>
        ))}
      </ProactivityTabs>
      {error && <InlineError>{error}</InlineError>}
    </Section>
  );
}
