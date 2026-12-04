import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { legacyApprovalMode, loadPrefs, persistPrefs } from "@/stores/prefs";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost" });
});

afterAll(async () => {
  await GlobalRegistrator.unregister();
});

const PREFS_KEY = "arden.desktop.prefs";

test("persistPrefs keeps a legacy approval mode until it is handed over", () => {
  localStorage.clear();
  const prefs = loadPrefs();
  localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, approvalMode: "ask" }));
  expect(legacyApprovalMode()).toBe("ask");

  persistPrefs({ ...prefs, sidebarWidth: 244 });
  expect(loadPrefs().sidebarWidth).toBe(244);
  expect(legacyApprovalMode()).toBe("ask");

  persistPrefs({ ...prefs, sidebarWidth: 244 }, { handedOver: true });
  expect(legacyApprovalMode()).toBeUndefined();
  expect(loadPrefs().sidebarWidth).toBe(244);
});

test("persistPrefs follows prefs written by another window", () => {
  localStorage.clear();
  const prefs = loadPrefs();
  persistPrefs({ ...prefs, sidebarWidth: 244 });
  const written = localStorage.getItem(PREFS_KEY);
  expect(written).not.toBeNull();

  localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, sidebarWidth: 320 }));
  persistPrefs({ ...prefs, sidebarWidth: 244 });
  expect(localStorage.getItem(PREFS_KEY)).toBe(written);
  expect(loadPrefs().sidebarWidth).toBe(244);
});
