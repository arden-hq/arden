import { installWindowPresentation } from "@/lib/dom/windowPresentation";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/newsreader/opsz.css";
import "@/styles.css";
import { App } from "@/app/App";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { loadPrefs } from "@/stores/prefs";
import { ICON_STROKE, IconContext } from "@/components/iconContext";
import { installMarkdownPerformanceConsole } from "@/lib/markdown/markdownPerformance";
import { installMainThreadPerformanceConsole } from "@/lib/dom/mainThreadPerformance";
import { paintBootCache, persistBootCache } from "@/actions/bootCache";
import { seedHomeLetter } from "@/features/home";
import { reportFirstPaint } from "@/lib/desktop/bootMarks";

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");

installBoardMotion(loadPrefs().reduceMotion);
installMarkdownPerformanceConsole();
installMainThreadPerformanceConsole();
installWindowPresentation();
reportFirstPaint();

const { letter } = paintBootCache();
if (letter) seedHomeLetter(letter);
persistBootCache();

createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
      <App />
    </IconContext.Provider>
  </StrictMode>
);
