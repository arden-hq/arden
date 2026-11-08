type NavigationGuard = (resume: () => void) => boolean;

let guard: NavigationGuard | null = null;

export function setNavigationGuard(next: NavigationGuard | null): void {
  guard = next;
}

export function withNavigationGuard(navigate: () => void): void {
  if (guard && !guard(navigate)) return;
  navigate();
}
