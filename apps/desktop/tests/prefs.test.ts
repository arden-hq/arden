import { expect, test } from "bun:test";
import { DEFAULT_PREFS, decodePrefs } from "@/stores/prefs";

test("a version 15 profile saved at the old Space step resumes at the Getting started kickoff", () => {
  const saved = { ...DEFAULT_PREFS, prefsVersion: 15, onboarding: "space" };
  expect(decodePrefs(saved)?.onboarding).toBe("kickoff");
  expect(decodePrefs({ ...saved, onboarding: "models" })?.onboarding).toBe("models");
  expect(decodePrefs({ ...saved, onboarding: "unknown" })?.onboarding).toBe("done");
});
