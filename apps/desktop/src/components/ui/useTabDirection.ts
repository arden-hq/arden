import { useRef, useEffect } from "react";

export function useTabDirection(order: readonly string[], current: string): number {
  const index = order.indexOf(current);
  const prev = useRef(index);
  // oxlint-disable-next-line react-hooks-js/refs -- the direction compares with the index the last passive effect committed; as state it is either sticky or needs the effect, both change the value
  const direction = index >= prev.current ? 1 : -1;
  useEffect(() => {
    prev.current = index;
  }, [index]);
  return direction;
}
