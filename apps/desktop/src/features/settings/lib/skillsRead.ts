import type { Skill } from "@arden-hq/protocol/skills";

import type { ReadCache } from "@/lib/data/readCache";
import { getState } from "@/stores";

export const skillsInStore: ReadCache<Skill[]> = {
  get: () => {
    const loaded = getState().skills;
    return loaded.length > 0 ? loaded : undefined;
  },
  set: (skills) => getState().setSkills(skills)
};
