import type { LineEnd } from "@/components/ui/lineEnd";

export function EndSlot({ end, part }: { end: LineEnd; part: string }) {
  return <span className={`line__end ${part}__end`}>{end.node}</span>;
}
