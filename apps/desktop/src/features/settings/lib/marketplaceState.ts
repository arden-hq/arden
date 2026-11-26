import type { ValueTable } from "@/lib/valueTable";
import type { MarketplaceSkill } from "@arden-hq/protocol/skills";

export type MarketplaceResult =
  | {
      readonly kind: "ready";
      readonly attempt: number;
      readonly query: string;
      readonly skills: ReadonlyArray<MarketplaceSkill>;
    }
  | {
      readonly kind: "error";
      readonly attempt: number;
      readonly query: string;
      readonly message: string;
    };

export type MarketplaceState =
  | { readonly kind: "too_short"; readonly query: string }
  | { readonly kind: "loading"; readonly query: string }
  | MarketplaceResult;

export const MARKETPLACE_STATE_KIND: ValueTable<MarketplaceState["kind"]> = {
  ready: "ready",
  error: "error",
  loading: "loading",
  tooShort: "too_short"
};

export function shownMarketplace(
  result: MarketplaceResult | null,
  query: string,
  attempt: number
): MarketplaceState {
  if (query.length < 2) return { kind: MARKETPLACE_STATE_KIND.tooShort, query };
  if (result !== null && result.attempt === attempt) return result;
  return { kind: MARKETPLACE_STATE_KIND.loading, query };
}

export const MARKETPLACE_SEARCH_DELAY_MS = 300;

export function formatSkillCount(count: number): string {
  return count === 1 ? "1 skill" : `${count} skills`;
}
