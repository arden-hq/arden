import { createContext } from "react";
import type { ArdenIconProps } from "@/components/icons";

type IconDefaults = Pick<ArdenIconProps, "color" | "size" | "strokeWidth">;

export const ICON_STROKE = 1.75;

export const IconContext = createContext<IconDefaults>({
  color: "currentColor",
  strokeWidth: ICON_STROKE
});
