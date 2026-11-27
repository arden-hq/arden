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

export function shownMarketplace(
  result: MarketplaceResult | null,
  query: string,
  attempt: number
): MarketplaceState {
  if (query.length < 2) return { kind: "too_short", query };
  if (result !== null && result.attempt === attempt) return result;
  return { kind: "loading", query };
}

export const MARKETPLACE_SEARCH_DELAY_MS = 300;

export function formatSkillCount(count: number): string {
  return count === 1 ? "1 skill" : `${count} skills`;
}
