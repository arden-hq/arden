import type { SpaceTask, SpaceTaskContractLine } from "@arden-hq/protocol/spaces/work";

type Criterion = Extract<SpaceTaskContractLine, { readonly kind: "criterion" }>;

export function criteriaOf(contract: SpaceTask["contract"]): Criterion[] {
  return contract.flatMap((line) => (line.kind === "criterion" ? [line] : []));
}
