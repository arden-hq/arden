import type { Skill } from "@arden-hq/protocol/skills";

export const SKILL_ORIGIN = { arden: "arden", shared: "shared" } as const satisfies Record<
  string,
  Skill["origin"]
>;
