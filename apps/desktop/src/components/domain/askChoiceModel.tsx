import { type ReactNode } from "react";

export const OTHER_ROW = { field: "field", button: "button" } as const;

export const digitKey = (n: number): string | undefined => (n > 9 ? undefined : String(n));

export type OtherRow =
  | { kind: "field"; filled: boolean; field: ReactNode }
  | { kind: "button"; open: boolean; onOpen: () => void }
  | null;
