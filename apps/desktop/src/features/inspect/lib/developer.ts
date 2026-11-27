export type DeveloperCommand = "fps" | "record" | "save" | "devtools";
export type DeveloperView = "controls" | "turns";

export interface DeveloperState {
  fps: boolean;
  fpsBusy: boolean;
  recording: boolean;
  traceBusy: boolean;
  hasTrace: boolean;
}
