import type { ReactNode } from "react";

export interface PlaygroundFrame {
  readonly id: string;
  readonly label: string;
  readonly caption: string;
  readonly bare?: boolean;
  readonly render: (width: number) => ReactNode;
}

export interface PlaygroundScene {
  readonly id: string;
  readonly label: string;
  readonly frames: readonly PlaygroundFrame[];
}
