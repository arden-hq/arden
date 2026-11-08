import type { SceneName } from "./data";

export type MacApp = "Arden" | "Mail" | "Finder";

export interface MacBridge {
  app(instant?: boolean): void;
  wide(): void;
  holdWide(on: boolean): void;
  front(app: MacApp): void;
  dockDot(on: boolean): void;
  keys(): void;
  mail(on: boolean): void;
  shoot(): Promise<void>;
  note(html: string | undefined): void;
  noteOpen(ms: number): Promise<void>;
  toDock(out: boolean): Promise<void>;
  bounce(times: number): Promise<void>;
  reset(): void;
  playing(scene: SceneName, ms: number): void;
  done(scene: SceneName): void;
}

declare global {
  interface Window {
    mac?: MacBridge;
    playScene?: (scene: SceneName) => void;
    stopScene?: (scene: SceneName) => void;
  }
}
