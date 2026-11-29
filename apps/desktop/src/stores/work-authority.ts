export type WorkAuthority =
  | { readonly known: false }
  | { readonly known: true; readonly before: string | null };

export const UNKNOWN_AUTHORITY: WorkAuthority = { known: false };

export function sameAuthority(left: WorkAuthority, right: WorkAuthority): boolean {
  return left.known ? right.known && left.before === right.before : !right.known;
}
