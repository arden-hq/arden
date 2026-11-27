import { LIST_ROW } from "@/components/ui/ListRow";
import { endMarks, type EndKind } from "@/components/ui/lineEnd";

export type SetupRole = "group" | "child" | "trigger" | "add";

export type SetupRowAttributesResult = {
  "data-end"?: EndKind;
  "data-end-over"?: "";
  className: string;
  "data-static": string | undefined;
};

const BASE_SETUP_ROW =
  'group/setup-row [--row-height:calc(var(--control-size-lg)+var(--space-2))] [--row-pad-inline:var(--space-2)] [--row-column-gap:var(--row-column-gap-sm)] text-inherit text-[inherit] leading-[inherit] grid grid-cols-[auto_minmax(0,1fr)] cursor-default disabled:cursor-default data-[static]:cursor-default data-[end="value"]:grid-cols-[minmax(0,1fr)_auto] data-[end="value"]:[&>.list-row\_\_end]:[--row-end-start:0px] not-data-[end="value"]:[--line-end-min:0px] [&>.list-row\_\_end]:[--row-end-start:0px] [&>.list-row\_\_end]:justify-self-end motion-reduce:transition-none';

const CHILD_SETUP_ROW =
  "automation-setup-row--child group/setup-child [--row-height:calc(var(--control-size-lg)+var(--space-1))] disabled:[--reveal:0] disabled:[--reveal-events:none] data-[static]:[--reveal:0] data-[static]:[--reveal-events:none]";

const ROLE_SKIN: Record<SetupRole, string> = {
  group: "group/setup-group-head aria-expanded:[&:not(:hover)]:bg-transparent",
  child: "",
  trigger: "group/setup-trigger-head group-data-[open]/setup-trigger:bg-transparent",
  add: "group/setup-add"
};

export function setupRowAttributes({
  role,
  fixed = false,
  chevron = true
}: {
  role: SetupRole;
  fixed?: boolean;
  chevron?: boolean;
}): SetupRowAttributesResult {
  const parts = [LIST_ROW, BASE_SETUP_ROW];
  if (role !== "group") parts.push(CHILD_SETUP_ROW);
  if (ROLE_SKIN[role] !== "") parts.push(ROLE_SKIN[role]);
  return {
    className: parts.join(" "),
    "data-static": fixed ? "" : undefined,
    ...endMarks(chevron ? { kind: "chevron", node: undefined } : undefined)
  };
}

export const SETUP_CHILD_ATTRIBUTES = setupRowAttributes({ role: "child" });
