import { createContext, use } from "react";
import type { AppSettingsTargetId } from "@/lib/navigation/appDestination";

export interface SettingsFocus {
  readonly target: AppSettingsTargetId | null;
  readonly arrival: number;
}

const EMPTY_FOCUS: SettingsFocus = { target: null, arrival: 0 };

export const SettingsFocusContext = createContext<SettingsFocus>(EMPTY_FOCUS);

export function useSettingsFocus(): SettingsFocus {
  return use(SettingsFocusContext);
}
