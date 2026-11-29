import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { expect, test } from "bun:test";
import { pageControls } from "../../../tooling/drive-page.mjs";

test("tree and click share the same visible control names", async () => {
  GlobalRegistrator.register({ url: "http://localhost" });
  try {
    document.body.innerHTML = `
      <button style="visibility:hidden" aria-label="Draft the Memory section"></button>
      <input type="checkbox" aria-labelledby="verb missing subject" aria-label="wrong fallback">
      <span id="verb">Draft the</span><span id="subject"> Memory section </span>
      <label for="plain">Publish later</label><input id="plain" type="checkbox" />
      <button aria-labelledby="missing" aria-label="Open settings"></button>
    `;
    for (const [index, control] of [...document.querySelectorAll("button, input")].entries()) {
      control.getBoundingClientRect = () => new DOMRect(10 * index, 0, 10, 10);
    }

    expect(pageControls()).toEqual([
      { ref: "e1", role: "input", name: "Draft the Memory section" },
      { ref: "e2", role: "input", name: "Publish later" },
      { ref: "e3", role: "button", name: "Open settings" }
    ]);
    const center = { x: 15, y: 5, label: "Draft the Memory section" };
    expect(pageControls({ name: "Draft the Memory section" })).toEqual(center);
    expect(pageControls({ ref: "e1" })).toEqual(center);
    expect(pageControls({ name: "Publish later" })).toEqual({ x: 25, y: 5, label: "Publish later" });
  } finally {
    await GlobalRegistrator.unregister();
  }
});
