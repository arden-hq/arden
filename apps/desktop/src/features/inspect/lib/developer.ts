export type DeveloperCommand = "fps" | "record" | "save" | "devtools";
export const DEVELOPER_VIEW = { controls: "controls", turns: "turns" } as const;
export type DeveloperView = (typeof DEVELOPER_VIEW)[keyof typeof DEVELOPER_VIEW];

export interface DeveloperState {
  fps: boolean;
  fpsBusy: boolean;
  recording: boolean;
  traceBusy: boolean;
  hasTrace: boolean;
}
