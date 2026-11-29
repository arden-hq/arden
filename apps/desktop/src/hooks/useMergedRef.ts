import { useCallback, type Ref, type RefCallback } from "react";

const attach = <T>(ref: Ref<T> | undefined, node: T | null): (() => void) => {
  if (typeof ref === "function") {
    const cleanup = ref(node);
    return typeof cleanup === "function" ? cleanup : () => ref(null);
  }
  if (!ref) return () => undefined;
  ref.current = node;
  return () => {
    ref.current = null;
  };
};

export function useMergedRef<T>(own: Ref<T>, theirs: Ref<T> | undefined): RefCallback<T> {
  return useCallback(
    (node: T | null) => {
      const detachOwn = attach(own, node);
      const detachTheirs = attach(theirs, node);
      return () => {
        detachOwn();
        detachTheirs();
      };
    },
    [own, theirs]
  );
}
