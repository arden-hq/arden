import { useMemo } from "react";
import type { SpaceDetail } from "@/api/spaces";
import { listSpaceRules } from "@/api/permissions";
import { performSpaceAction, runSpaceAction } from "@/actions/spaces/effects";
import { useRuleList } from "@/components/domain/rules/useRuleList";
import { ShieldCheck } from "@/components/icons";
import type { Link } from "@/components/layout/Layout";
import { spaceActionTarget, spaceActionsOffered } from "@/domain/space/spaceActions";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { selectSpaceKind } from "@/stores/session-space";
import { useSpaceMutable } from "./SpaceMutationContext";

export function useSpaceRules(spaceKey: string) {
  return useRuleList(`space-rules:${spaceKey}`, () => listSpaceRules(spaceKey));
}

export function useSpaceLinks(detail: SpaceDetail, onOpenRules: () => void): Link[] {
  const mutable = useSpaceMutable();
  const kind = useStore((s) => selectSpaceKind(s, detail.key));
  const target = useMemo(() => spaceActionTarget(detail, kind), [detail, kind]);
  const memory = useMemo(
    () =>
      spaceActionsOffered({ space: target, reach: "aimed", mutable, atSpaceHome: true }).find(
        (action) => action.id === "open-memory"
      ),
    [target, mutable]
  );
  const rules = useSpaceRules(detail.key);
  let count: string | number | undefined;
  if (rules.readFailed) count = "Couldn’t read";
  else if (rules.rules !== undefined) count = rules.rules.length || "None";
  const links: Link[] = [];
  if (memory?.kind === "destination")
    links.push({
      key: memory.id,
      icon: <memory.icon size={ICON.SM} aria-hidden />,
      label: memory.label,
      disabled: memory.availability.state === "disabled",
      title: memory.availability.state === "disabled" ? memory.availability.reason : undefined,
      onOpen: () => runSpaceAction(memory.label, () => performSpaceAction(memory, target))
    });
  links.push({
    key: "rules",
    nestedViewId: "rules",
    icon: <ShieldCheck size={ICON.SM} aria-hidden />,
    label: "Rules",
    meta: count,
    onOpen: onOpenRules
  });
  return links;
}
