import type { RuleSavedIn } from "@arden-hq/protocol/runs";

export function savedPlace(savedIn: RuleSavedIn): string {
  switch (savedIn.kind) {
    case "space":
      return `in ${savedIn.name}`;
    case "system":
      return "in Arden's own jobs";
    case "everywhere":
      return "everywhere";
  }
}
