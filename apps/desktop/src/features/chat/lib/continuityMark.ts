import { createContext } from "react";

export interface ContinuityMarkValue {
  readonly before: string | null;
  readonly label: string;
}
export const ContinuityMark = createContext<ContinuityMarkValue>({ before: null, label: "" });
