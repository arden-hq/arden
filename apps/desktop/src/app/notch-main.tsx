import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MotionPolicy } from "@/components/MotionPolicy";
import { ICON_STROKE, IconContext } from "@/components/iconContext";
import { Notch, parseNotchGeometry } from "@/features/notch";
import { notchBridge } from "@/lib/desktop/bridge";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { loadPrefs } from "@/stores/prefs";
import "@/styles.css";

const host = document.querySelector<HTMLDivElement>("#app");
if (!host) throw new Error("Missing #app");

installBoardMotion(loadPrefs().reduceMotion);

document.documentElement.dataset.theme = "dark";
document.body.classList.add("notch-mode");

const root = createRoot(host);

notchBridge().onGeometry((value) => {
  const geometry = parseNotchGeometry(value);
  if (geometry === undefined) return;
  root.render(
    <StrictMode>
      <MotionPolicy>
        <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
          <Notch geometry={geometry} />
        </IconContext.Provider>
      </MotionPolicy>
    </StrictMode>
  );
});
