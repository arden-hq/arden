import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Reflect.deleteProperty(Element.prototype, "animate");

const { act, createElement, useRef } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ListRow } = await import("@/components/ui/ListRow");
const { ModalScrim } = await import("@/components/ui/ModalScrim");
const { OverlayLayerScope, useOverlayLayer } = await import("@/lib/dom/overlayStack");
import type { ScrimTone } from "@/lib/dom/overlayStack";

let observersCreated = 0;
const originalResizeObserver = globalThis.ResizeObserver;
class CountingResizeObserver {
  constructor() {
    observersCreated += 1;
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
Reflect.set(globalThis, "ResizeObserver", CountingResizeObserver);

const listHost = document.createElement("div");
document.body.appendChild(listHost);
const listRoot = createRoot(listHost);

await act(async () => {
  listRoot.render(
    createElement(
      "div",
      null,
      createElement(ListRow, { as: "button", label: "Short label" }),
      createElement(ListRow, {
        as: "button",
        label: "A very long truncated chat title that overflows its container"
      })
    )
  );
});

const mountObservers = observersCreated;
const initialTooltip = document.querySelector(".arden-tooltip") !== null;
const hasNativeTitle = listHost.querySelector("[title]") !== null;

const longRow = listHost.querySelectorAll("button")[1];
const titleSpan = longRow?.querySelector<HTMLElement>(".list-row__title");
if (!longRow || !titleSpan) throw new Error("missing ListRow elements");

Object.defineProperty(titleSpan, "scrollWidth", { value: 320, configurable: true });
Object.defineProperty(titleSpan, "clientWidth", { value: 120, configurable: true });
titleSpan.style.textOverflow = "ellipsis";

await act(async () => {
  longRow.focus();
});
const focusedTooltip = document.querySelector(".arden-tooltip")?.textContent ?? null;

await act(async () => {
  longRow.blur();
});
const blurredTooltip = document.querySelector(".arden-tooltip") !== null;

await act(async () => listRoot.unmount());
listHost.remove();
Reflect.set(globalThis, "ResizeObserver", originalResizeObserver);

const scrimHost = document.createElement("div");
document.body.appendChild(scrimHost);
const scrimRoot = createRoot(scrimHost);

const Harness = ({ open, tone }: { readonly open: boolean; readonly tone: ScrimTone }) => {
  const ref = useRef<HTMLDivElement>(null);
  const layer = useOverlayLayer(ref, open, () => undefined, {
    sharedScrim: true,
    sharedScrimOpen: open,
    scrimTone: tone
  });
  return createElement(OverlayLayerScope, {
    layer,
    children: [
      createElement("div", { key: "layer", ref }),
      createElement(ModalScrim, { key: "scrim" })
    ]
  });
};

await act(async () => {
  scrimRoot.render(createElement(Harness, { open: false, tone: "default" }));
});
const idleScrim = document.querySelector("[data-shared-modal-scrim]") !== null;

await act(async () => {
  scrimRoot.render(createElement(Harness, { open: true, tone: "default" }));
});
const defaultScrim = document.querySelector("[data-shared-modal-scrim]");
const defaultState = defaultScrim?.getAttribute("data-overlay-state") ?? null;
const defaultHasBlur = defaultScrim?.className.includes("backdrop-blur") ?? false;

await act(async () => {
  scrimRoot.render(createElement(Harness, { open: true, tone: "media" }));
});
const mediaScrim = document.querySelector("[data-shared-modal-scrim]");
const mediaTone = mediaScrim?.getAttribute("data-tone") ?? null;
const mediaHasBlur = mediaScrim?.className.includes("backdrop-blur-[var(--modal-scrim-blur)]") ?? false;

await act(async () => {
  scrimRoot.render(createElement(Harness, { open: false, tone: "media" }));
});
const closingState =
  document.querySelector("[data-shared-modal-scrim]")?.getAttribute("data-overlay-state") ?? null;

await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 260));
});
const afterExitScrim = document.querySelector("[data-shared-modal-scrim]") !== null;

await act(async () => scrimRoot.unmount());
scrimHost.remove();

process.stdout.write(
  [
    `mountObservers=${mountObservers}`,
    `initialTooltip=${initialTooltip}`,
    `hasNativeTitle=${hasNativeTitle}`,
    `focusedTooltip=${focusedTooltip}`,
    `blurredTooltip=${blurredTooltip}`,
    `idleScrim=${idleScrim}`,
    `defaultState=${defaultState}`,
    `defaultHasBlur=${defaultHasBlur}`,
    `mediaTone=${mediaTone}`,
    `mediaHasBlur=${mediaHasBlur}`,
    `closingState=${closingState}`,
    `afterExitScrim=${afterExitScrim}`
  ].join("\n")
);
await GlobalRegistrator.unregister();
