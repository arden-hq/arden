import { openFeedback } from "@/actions/feedback";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/newsreader/opsz.css";
import "@/styles.css";
import { ICON_STROKE, IconContext } from "@/components/iconContext";
import { FeedbackPanel } from "@/features/feedback/FeedbackPanel";
import type { FeedbackReceipt, Report } from "@/features/feedback/model";
import screen from "./screen.jpg";
import { installBoardMotion } from "@/lib/motion/boardMotion";
import { loadPrefs } from "@/stores/prefs";
import { useOnMount } from "@/lib/react/useOnMount";

installBoardMotion(loadPrefs().reduceMotion);

const sent: Report[] = [];
let receipts: FeedbackReceipt[] = [];

async function screenAsJpeg(): Promise<string> {
  const response = await fetch(screen);
  const blob = await response.blob();
  return await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}

window.ardenDesktop = {
  ...window.ardenDesktop,
  feedback: {
    list: async () => receipts,
    problemLog: async () => [],
    submit: async (report) => {
      sent.push(report);
      const receipt: FeedbackReceipt = {
        id: report.id,
        comment: report.comment || report.annotations[0]?.comment || "",
        createdAt: new Date().toISOString(),
        status: "sent"
      };
      receipts = [receipt, ...receipts];
      return receipt;
    },
    retry: async (id) => ({ id, comment: "", createdAt: new Date().toISOString(), status: "sent" }),
    remove: async (id) => {
      receipts = receipts.filter((receipt) => receipt.id !== id);
    },
    capture: async () => await screenAsJpeg()
  }
};
Object.assign(window, { __feedbackSent: sent });

let opened = false;
function Harness(): React.JSX.Element {
  useOnMount(() => {
    if (opened) return;
    opened = true;
    openFeedback();
  });
  return (
    <>
      <img
        src={screen}
        alt="A sample Arden screen"
        style={{ position: "fixed", inset: 0, width: "100%", height: "100%", objectFit: "cover" }}
      />
      <FeedbackPanel />
    </>
  );
}

const root = document.querySelector<HTMLDivElement>("#app");
if (!root) throw new Error("Missing #app");
createRoot(root).render(
  <StrictMode>
    <IconContext.Provider value={{ color: "currentColor", strokeWidth: ICON_STROKE }}>
      <Harness />
    </IconContext.Provider>
  </StrictMode>
);
