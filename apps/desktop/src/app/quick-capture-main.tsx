import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist-mono";
import "@/styles.css";
import { QuickCapture } from "@/app/QuickCapture";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { loadPrefs } from "@/stores/prefs";
import { ICON_STROKE, IconContext } from "@/components/iconContext";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");

installBoardMotion(loadPrefs().reduceMotion);

document.body.classList.add("quick-capture-mode");

createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
      <QuickCapture />
    </IconContext.Provider>
  </StrictMode>
);
