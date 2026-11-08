export interface FlyoutRoute {
  readonly closeKey: string;
  readonly keepKey: string;
  readonly landed: boolean;
}

export interface FlyoutHold {
  readonly route: FlyoutRoute;
  readonly landing: boolean;
}

export function stepFlyoutHold(
  hold: FlyoutHold,
  route: FlyoutRoute
): { readonly hold: FlyoutHold; readonly close: boolean } {
  const was = hold.route;
  if (was.keepKey !== route.keepKey)
    return { hold: { route, landing: !route.landed }, close: false };
  if (hold.landing) return { hold: { route, landing: !route.landed }, close: false };
  return { hold: { route, landing: false }, close: was.closeKey !== route.closeKey };
}
