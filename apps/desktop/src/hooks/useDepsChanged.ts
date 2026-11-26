import { useState } from "react";

export function useDepsChanged(deps: readonly unknown[]): boolean {
  const [held, setHeld] = useState(deps);
  if (held.length === deps.length && held.every((value, index) => Object.is(value, deps[index])))
    return false;
  setHeld(deps);
  return true;
}
