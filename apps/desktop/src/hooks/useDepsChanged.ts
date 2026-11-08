import { useState } from "react";

/** True on the render in which any of `deps` differs (`Object.is`) from the
 *  previous render's; false on mount. The render-time twin of an effect's dep
 *  list: a component adjusts its own state right there, while rendering,
 *  instead of committing a stale frame and correcting it from an effect
 *  (react.dev, "Adjusting some state when a prop changes"). React discards the
 *  render that saw the change and re-runs it at once with the new deps held. */
export function useDepsChanged(deps: readonly unknown[]): boolean {
  const [held, setHeld] = useState(deps);
  if (held.length === deps.length && held.every((value, index) => Object.is(value, deps[index])))
    return false;
  setHeld(deps);
  return true;
}
