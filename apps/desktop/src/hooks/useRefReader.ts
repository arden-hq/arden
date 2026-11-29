import { useCallback, type RefObject } from "react";

export function useRefReader<T>(ref: RefObject<T>): () => T {
  return useCallback(() => ref.current, [ref]);
}
