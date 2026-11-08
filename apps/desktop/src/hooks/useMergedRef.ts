import { useCallback, type Ref, type RefCallback } from "react";

/** Writes `node` into `ref` and returns how to take it back: the ref
 *  callback's own cleanup (React 19) when it returns one, else a null write. */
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

/** One callback ref that writes the node into both refs it was handed,
 *  callback or object alike, and takes it back from both on detach — for a
 *  component that merges its own ref onto an element that already has one.
 *  Stable while both refs are, so React does not detach and reattach it on
 *  every render. A hook, so a component can hand it to an element it redraws
 *  and still compile: the compiler cannot tell a local ref-writing function
 *  passed to a call from one read during render. */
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
