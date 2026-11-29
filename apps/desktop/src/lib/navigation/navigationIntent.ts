let pending: AbortController | undefined;

export function beginNavigation(): AbortSignal {
  pending?.abort();
  pending = new AbortController();
  return pending.signal;
}
