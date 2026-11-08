import { setRootSwitch } from "@/lib/dom/rootRules";

let clearing = 0;

export function startPaneResize(): void {
  cancelAnimationFrame(clearing);
  setRootSwitch("paneResizing", "");
}

export function endPaneResize(): void {
  cancelAnimationFrame(clearing);
  clearing = requestAnimationFrame(() => {
    clearing = requestAnimationFrame(() => {
      setRootSwitch("paneResizing", undefined);
    });
  });
}
