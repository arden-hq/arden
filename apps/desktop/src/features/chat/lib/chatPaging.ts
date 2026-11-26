const OLDER_PAGE_EDGE_PX = 120;

export function shouldLoadOlderPage({
  hasMoreBefore,
  loadingBefore,
  firstDrawnIndex,
  scrollTopPx,
  nearTail
}: {
  readonly hasMoreBefore: boolean;
  readonly loadingBefore: boolean;
  readonly firstDrawnIndex: number | undefined;
  readonly scrollTopPx: number;
  readonly nearTail: boolean;
}): boolean {
  if (!hasMoreBefore || loadingBefore) return false;
  if (scrollTopPx < OLDER_PAGE_EDGE_PX) return true;
  return firstDrawnIndex === 0 && !nearTail;
}
