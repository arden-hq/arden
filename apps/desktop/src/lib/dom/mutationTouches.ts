export function mutationTouches(records: readonly MutationRecord[], selector: string): boolean {
  return records.some((record) =>
    [...record.addedNodes, ...record.removedNodes].some(
      (node) =>
        node instanceof Element && (node.matches(selector) || node.querySelector(selector) !== null)
    )
  );
}
