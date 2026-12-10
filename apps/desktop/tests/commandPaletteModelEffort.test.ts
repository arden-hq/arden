import { expect, test } from "bun:test";
import type { ElevatedServiceTier, ModelProvider } from "@arden-hq/protocol/models";
import { buildEffortView, buildProviderView, buildSpeedView } from "@/lib/menu/commandEntries/views";

const providers: ReadonlyArray<ModelProvider> = [
  {
    id: "gemini",
    name: "Gemini",
    models: [
      {
        id: "gemini-4-neon",
        name: "Gemini 4 Neon",
        reasoningEfforts: ["low", "medium", "high", "xhigh"],
        serviceTiers: []
      },
      {
        id: "gemini-fast",
        name: "Gemini Fast",
        reasoningEfforts: [],
        serviceTiers: []
      }
    ]
  }
];

test("buildProviderView opens an effort picker for reasoning models and switches directly for non-reasoning models", async () => {
  const switched: string[] = [];
  const efforts: Array<[string, string]> = [];

  const providerView = buildProviderView(
    providers,
    "gemini-fast",
    { "gemini-4-neon": "medium" },
    async (model) => {
      switched.push(model);
    },
    async (model, effort) => {
      efforts.push([model, effort]);
    }
  );

  const geminiEntry = providerView.entries[0];
  expect(geminiEntry?.children).toBeDefined();
  const modelView = geminiEntry?.children?.();
  expect(modelView?.entries.map((entry) => entry.id)).toEqual([
    "model:gemini-4-neon",
    "model:gemini-fast"
  ]);

  const neonEntry = modelView?.entries[0];
  const fastEntry = modelView?.entries[1];
  expect(neonEntry?.children).toBeDefined();
  expect(neonEntry?.run).toBeUndefined();
  expect(fastEntry?.children).toBeUndefined();
  expect(fastEntry?.run).toBeDefined();

  const effortView = neonEntry?.children?.();
  expect(effortView?.entries.map((entry) => ({ label: entry.label, hint: entry.hint }))).toEqual([
    { label: "Low", hint: undefined },
    { label: "Medium", hint: "current" },
    { label: "High", hint: undefined },
    { label: "Extra high", hint: undefined }
  ]);

  await effortView?.entries[2]?.run?.();
  expect(switched).toEqual(["gemini-4-neon"]);
  expect(efforts).toEqual([["gemini-4-neon", "high"]]);
});

test("buildEffortView only updates effort when already on the current model", async () => {
  const switched: string[] = [];
  const efforts: Array<[string, string]> = [];

  const view = buildEffortView({
    model: "gemini-4-neon",
    modelTitle: "Gemini 4 Neon",
    efforts: ["low", "medium", "high"],
    currentEffort: "medium",
    isCurrentModel: true,
    applyModel: async (model) => {
      switched.push(model);
    },
    applyEffort: async (model, effort) => {
      efforts.push([model, effort]);
    }
  });

  await view.entries[1]?.run?.();
  expect(switched).toEqual([]);
  expect(efforts).toEqual([]);

  await view.entries[0]?.run?.();
  expect(switched).toEqual([]);
  expect(efforts).toEqual([["gemini-4-neon", "low"]]);
});

test("buildSpeedView updates speed and maps Standard to null", async () => {
  const speeds: Array<[string, ElevatedServiceTier | null]> = [];

  const view = buildSpeedView({
    model: "openai-codex/gpt-6.2-sol",
    modelTitle: "GPT-6.2 Sol",
    speeds: ["standard", "fast", "ultrafast"],
    currentSpeed: "fast",
    applySpeed: async (model, tier) => {
      speeds.push([model, tier]);
    }
  });

  expect(view.entries.map((entry) => ({ label: entry.label, hint: entry.hint }))).toEqual([
    { label: "Standard", hint: undefined },
    { label: "Fast", hint: "current" },
    { label: "Ultrafast", hint: undefined }
  ]);

  await view.entries[1]?.run?.();
  expect(speeds).toEqual([]);

  await view.entries[2]?.run?.();
  await view.entries[0]?.run?.();
  expect(speeds).toEqual([
    ["openai-codex/gpt-6.2-sol", "ultrafast"],
    ["openai-codex/gpt-6.2-sol", null]
  ]);
});
