import type { SpaceTask, SpaceTaskContractLine } from "@arden-hq/protocol/spaces/work";
import { SPACE_TASK_CONTRACT_LINE_KIND } from "@/lib/protocolValues/spaces";

type Criterion = Extract<SpaceTaskContractLine, { readonly kind: "criterion" }>;

export function criteriaOf(contract: SpaceTask["contract"]): Criterion[] {
  return contract.flatMap((line) =>
    line.kind === SPACE_TASK_CONTRACT_LINE_KIND.criterion ? [line] : []
  );
}
