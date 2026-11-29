import { isPlainObject } from "@arden-hq/std/json";
export function replaceEqualDeep<T>(prev: unknown, next: T): T {
  if (prev === next) return next;
  const array = Array.isArray(prev) && Array.isArray(next);
  if (array || (isPlainObject(prev) && isPlainObject(next))) {
    const prevRecord = prev as Record<PropertyKey, unknown>;
    const nextRecord = next as Record<PropertyKey, unknown>;
    const prevKeys = array ? (prev as unknown[]) : Object.keys(prevRecord);
    const nextKeys = array ? (next as unknown[]) : Object.keys(nextRecord);
    const prevSize = prevKeys.length;
    const nextSize = nextKeys.length;
    const copy: Record<PropertyKey, unknown> = array
      ? (new Array(nextSize) as unknown as Record<PropertyKey, unknown>)
      : {};
    let equalItems = 0;
    for (let i = 0; i < nextSize; i++) {
      const key = array ? i : (nextKeys[i] as PropertyKey);
      if (
        ((!array && (prevKeys as string[]).includes(key as string)) || array) &&
        prevRecord[key] === undefined &&
        nextRecord[key] === undefined
      ) {
        copy[key] = undefined;
        equalItems++;
      } else {
        copy[key] = replaceEqualDeep(prevRecord[key], nextRecord[key]);
        if (copy[key] === prevRecord[key] && prevRecord[key] !== undefined) equalItems++;
      }
    }
    return prevSize === nextSize && equalItems === prevSize ? (prev as T) : (copy as T);
  }
  return next;
}

export function shareMapValues<K, V>(prev: Map<K, V>, next: Map<K, V>): Map<K, V> {
  let identical = prev.size === next.size;
  const shared = new Map<K, V>();
  for (const [key, incoming] of next) {
    const existing = prev.get(key);
    const value = existing === undefined ? incoming : replaceEqualDeep(existing, incoming);
    if (value !== existing) identical = false;
    shared.set(key, value);
  }
  return identical ? prev : shared;
}
