import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost" });
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
Reflect.deleteProperty(Element.prototype, "animate");
const app = document.createElement("div");
app.id = "app";
document.body.append(app);

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { hasBlockingOverlay } = await import("@/lib/dom/overlayStack");
const { Dialog } = await import("@/components/ui/Dialog");
const { Palette } = await import("@/components/ui/Palette");

async function blocks(element: ReturnType<typeof createElement>): Promise<boolean> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(element);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const blocking = hasBlockingOverlay();
  await act(async () => root.unmount());
  host.remove();
  return blocking;
}

const close = (): void => {};
const result = {
  dialog: await blocks(createElement(Dialog, { open: true, onClose: close, ariaLabel: "Check", children: "Body" })),
  palette: await blocks(
    createElement(Palette, { open: true, onClose: close, label: "Check", kind: "command", children: "Body" })
  )
};
process.stdout.write(`dialog ${result.dialog} palette ${result.palette}`);
await GlobalRegistrator.unregister();
