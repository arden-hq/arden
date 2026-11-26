import { LIST_ROW } from "@/components/ui/ListRow";
import { endMarks, type EndKind } from "@/components/ui/lineEnd";
import "./setup-rows.css";

export const SETUP_ROLE = {
  group: "group",
  child: "child",
  trigger: "trigger",
  add: "add"
} as const;
export type SetupRole = (typeof SETUP_ROLE)[keyof typeof SETUP_ROLE];

export type SetupRowAttributesResult = {
  "data-end"?: EndKind;
  "data-end-over"?: "";
  className: string;
  "data-static": string | undefined;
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
  const skin = {
    group: "automation-setup-group__head",
    child: "",
    trigger: "automation-setup-trigger__head",
    add: "automation-setup-add"
  }[role];
  return {
    className: `${LIST_ROW} automation-setup-row ${role === SETUP_ROLE.group ? "" : "automation-setup-row--child"} ${skin}`,
    "data-static": fixed ? "" : undefined,
    ...endMarks(chevron ? { kind: "chevron", node: undefined } : undefined)
  };
}

export const SETUP_CHILD_ATTRIBUTES = setupRowAttributes({ role: "child" });
