import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionPolicy } from "@/components/MotionPolicy";
import { loadPrefs } from "@/stores/prefs";
import "@fontsource-variable/geist-mono";
import "@/styles.css";
import { AsideCapsule } from "@/app/AsideCapsule";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { ICON_STROKE, IconContext } from "@/components/iconContext";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");

installBoardMotion(loadPrefs().reduceMotion);

document.body.classList.add("aside-mode");

createRoot(root).render(
  <StrictMode>
    <MotionPolicy>
      <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
        <AsideCapsule />
      </IconContext.Provider>
    </MotionPolicy>
  </StrictMode>
);
