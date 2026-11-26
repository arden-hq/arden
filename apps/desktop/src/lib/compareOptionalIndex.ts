export function compareOptionalIndex(
  left: number | null | undefined,
  right: number | null | undefined
): number {
  if (left === right) return 0;
  if (left === undefined || left === null) return -1;
  if (right === undefined || right === null) return 1;
  return left - right;
}
