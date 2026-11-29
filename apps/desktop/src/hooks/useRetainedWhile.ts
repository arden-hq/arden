import { useState } from "react";

export function useRetainedWhile<T>(live: boolean, value: T): T | undefined {
  const [held, setHeld] = useState<{ readonly value: T } | undefined>(undefined);
  if (live && (held === undefined || !Object.is(held.value, value))) setHeld({ value });
  return live ? value : held?.value;
}
