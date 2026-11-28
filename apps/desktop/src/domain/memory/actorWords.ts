import type { Automation } from "@arden-hq/protocol/automations";

const ACTOR_KIND = {
  owner: "owner",
  agent: "agent",
  capture: "capture",
  system: "system",
  automation: "automation"
} as const;

type MemoryActor =
  | { readonly kind: typeof ACTOR_KIND.owner }
  | { readonly kind: typeof ACTOR_KIND.agent }
  | { readonly kind: typeof ACTOR_KIND.capture }
  | { readonly kind: typeof ACTOR_KIND.system }
  | { readonly kind: typeof ACTOR_KIND.automation; readonly ref: string };

const AUTOMATION_ACTOR = /^Automation\s+(\S+)$/u;
const OWNER_ACTOR = /^user(:|$)/u;

function parseMemoryActor(actor: string): MemoryActor {
  const automation = AUTOMATION_ACTOR.exec(actor);
  if (automation?.[1] !== undefined) return { kind: ACTOR_KIND.automation, ref: automation[1] };
  if (OWNER_ACTOR.test(actor)) return { kind: ACTOR_KIND.owner };
  if (actor === "Agent") return { kind: ACTOR_KIND.agent };
  if (actor === "memory:capture") return { kind: ACTOR_KIND.capture };
  return { kind: ACTOR_KIND.system };
}

export function memoryActorWords(
  actor: string,
  automations: readonly Pick<Automation, "automation_ref" | "name">[] | null
): string {
  const parsed = parseMemoryActor(actor);
  switch (parsed.kind) {
    case ACTOR_KIND.owner:
      return "You";
    case ACTOR_KIND.agent:
      return "Arden";
    case ACTOR_KIND.capture:
      return "Memory capture";
    case ACTOR_KIND.system:
      return "System";
    case ACTOR_KIND.automation: {
      const name = automations?.find((a) => a.automation_ref === parsed.ref)?.name.trim();
      return name ? name : "An automation";
    }
  }
}
