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
import { Select } from "@/components/ui/Select";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useStore } from "@/stores";

const PROACTIVITY_OPTIONS: readonly {
  readonly value: SpaceProactivity;
  readonly label: string;
  readonly description: string;
}[] = [
  { value: SPACE_PROACTIVITY.notify, label: "Notify", description: "Post alerts only" },
  { value: SPACE_PROACTIVITY.prepare, label: "Prepare", description: "Post and prep context" },
  { value: SPACE_PROACTIVITY.act, label: "Act", description: "Post and run full Tasks" }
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
      <Select
        size="sm"
        aria-label="When events arrive"
        value={stored}
        options={PROACTIVITY_OPTIONS}
        disabled={!mutable || busy}
        onChange={pick}
      />
      {error && <InlineError>{error}</InlineError>}
    </Section>
  );
}
