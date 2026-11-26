import type { ValueTable } from "@/lib/valueTable";
export type Selected =
  | { kind: "agent" }
  | { kind: "arden"; id: number }
  | { kind: "manual"; id: string };

export const SELECTED_KIND: ValueTable<Selected["kind"]> = {
  agent: "agent",
  manual: "manual",
  arden: "arden"
};

export function selectionFor(
  ardenTerminals: readonly { readonly id: number }[],
  terminals: readonly { readonly id: string }[]
): (tabId: string) => Selected {
  const byTab = new Map<string, Selected>([
    ...ardenTerminals.map((terminal): [string, Selected] => [
      `arden-${terminal.id}`,
      { kind: "arden", id: terminal.id }
    ]),
    ...terminals.map((terminal): [string, Selected] => [
      `manual-${terminal.id}`,
      { kind: "manual", id: terminal.id }
    ])
  ]);
  return (tabId) => byTab.get(tabId) ?? { kind: "agent" };
}
