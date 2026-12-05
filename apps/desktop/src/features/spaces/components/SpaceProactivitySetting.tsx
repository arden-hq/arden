import { useState } from "react";
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_PROACTIVITY,
  type SpaceDetail,
  type SpaceProactivity
} from "@arden-hq/protocol/spaces";
import { updateSpaceSettings } from "@/actions/spaces/detail";
import { SpaceOpenSection } from "@/components/layout/SpacePeekLayout";
import { ContextMenu } from "@/components/ui/ContextMenu";
import { InlineError } from "@/components/ui/InlineError";
import { ListRow } from "@/components/ui/ListRow";
import { menuUnder, type MenuAt } from "@/components/ui/menuAt";
import { ValueTrigger } from "@/components/ui/ValueTrigger";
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

const OPTION_BY_VALUE: Record<
  SpaceProactivity,
  { readonly label: string; readonly description: string }
> = {
  notify: { label: "Notify", description: "Post alerts only" },
  prepare: { label: "Prepare", description: "Post and prep context" },
  act: { label: "Act", description: "Post and run full Tasks" }
};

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
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const mutation = useMutationState<"save">();
  const { busy, error } = mutation;
  const current = OPTION_BY_VALUE[stored];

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
    <SpaceOpenSection ariaLabel="Proactivity" divider>
      <ListRow
        label="Proactivity"
        detail={current.description}
        end={{
          kind: "value",
          node: (
            <ValueTrigger
              label={`Proactivity: ${current.label}`}
              open={menu !== null}
              disabled={!mutable || busy}
              onOpen={(event) => setMenu(menu !== null ? null : menuUnder(event, "end"))}
            >
              {current.label}
            </ValueTrigger>
          )
        }}
      />
      {error && <InlineError>{error}</InlineError>}
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel="Proactivity"
        entries={PROACTIVITY_OPTIONS.map((option) => ({
          id: option.value,
          label: option.label,
          hint: option.description,
          checked: option.value === stored,
          disabled: !mutable || busy,
          run: () => pick(option.value)
        }))}
      />
    </SpaceOpenSection>
  );
}
