import type { RuleSavedIn } from "@arden-hq/protocol/runs";
import { RULE_SAVED_IN_KIND } from "@/lib/protocolValues/runs";

export function savedPlace(savedIn: RuleSavedIn): string {
  switch (savedIn.kind) {
    case RULE_SAVED_IN_KIND.space:
      return `in ${savedIn.name}`;
    case RULE_SAVED_IN_KIND.system:
      return "in Arden's own jobs";
    case RULE_SAVED_IN_KIND.everywhere:
      return "everywhere";
  }
}

export function savedPlaceLabel(savedIn: RuleSavedIn): string {
  const words = savedPlace(savedIn);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
