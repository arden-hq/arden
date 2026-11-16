/**
 * The one rule for which side an anchored panel opens on: it leaves its preferred side only when it
 * does not fit there and the opposite side has more room. Tooltips, popovers and pickers share it,
 * for both axes.
 */
export function flipsToOpposite(need: number, room: number, oppositeRoom: number): boolean {
  return need > room && oppositeRoom > room;
}
