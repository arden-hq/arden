import { useRef } from "react";

export function useDenseArray<State, Items extends readonly unknown[]>(
  select: (state: State) => Items
): (state: State) => Items {
  const cached = useRef<Items | undefined>(undefined);
  return (state) => {
    const current = select(state);
    const previous = cached.current;
    if (
      previous !== undefined &&
      (previous === current ||
        (previous.length === current.length &&
          current.every((item, index) => Object.is(item, previous[index]))))
    )
      return previous;
    cached.current = current;
    return current;
  };
}
