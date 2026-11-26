import type { WikiRestoreSide } from "@arden-hq/protocol/wiki";
export const WIKI_RESOURCE_STATE = { active: "active", archived: "archived" } as const;

export const WIKI_PAGE_LIFECYCLE = { active: "active", redirect: "redirect" } as const;

export const WIKI_RESTORE_SIDE = { before: "before", after: "after" } as const satisfies Record<
  string,
  WikiRestoreSide
>;
