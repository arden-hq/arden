import { NavigationHistory as GenericNavigationHistory } from "@/lib/navigation/navigationHistory";

export interface NavigationLocation {
  path: string;
  anchor: string | null;
  scrollTop: number;
  focusSelector: string | null;
}

function sameDestination(left: NavigationLocation, right: NavigationLocation) {
  return left.path === right.path && left.anchor === right.anchor;
}

export class NavigationHistory extends GenericNavigationHistory<NavigationLocation> {
  constructor(limit = 100) {
    super(sameDestination, limit);
  }
}
