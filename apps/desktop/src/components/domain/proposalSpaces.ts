import type { Space } from "@/api/types";
import { usableSpaces } from "@/domain/space/usableSpaces";
import { useStore } from "@/stores";

export function useUsableSpaces(): readonly Space[] {
  const recordOrder = useStore((state) => state.spaces.recordOrder);
  const recordsById = useStore((state) => state.spaces.recordsById);
  return usableSpaces(recordOrder.flatMap((spaceId) => recordsById[spaceId] ?? []));
}
