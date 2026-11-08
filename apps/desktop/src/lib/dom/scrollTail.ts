export function scrollTailTop(scroller: {
  readonly scrollHeight: number;
  readonly clientHeight: number;
}): number {
  return Math.max(0, scroller.scrollHeight - 1 - scroller.clientHeight);
}
