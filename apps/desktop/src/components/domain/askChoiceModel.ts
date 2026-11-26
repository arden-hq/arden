import { type ReactNode } from "react";

export const OTHER_ROW_KIND = { field: "field", button: "button" } as const;

export const digitKey = (n: number): string | undefined => (n > 9 ? undefined : String(n));

export type OtherRow =
  | { kind: typeof OTHER_ROW_KIND.field; filled: boolean; field: ReactNode }
  | { kind: typeof OTHER_ROW_KIND.button; open: boolean; onOpen: () => void }
  | null;
