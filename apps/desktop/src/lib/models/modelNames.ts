import type { ModelOption, ModelProvider } from "@arden-hq/protocol/models";

export function modelTail(model: string): string {
  const slash = model.lastIndexOf("/");
  return slash >= 0 ? model.slice(slash + 1) : model;
}

export function providerName(provider: Pick<ModelProvider, "id" | "name">): string {
  return provider.name.trim() || provider.id;
}

export function modelName(model: Pick<ModelOption, "id" | "name">): string {
  return model.name.trim() || modelTail(model.id);
}

const MODEL_NAME_STEMS = ["gpt", "claude", "gemini", "llama", "mistral", "qwen", "grok"];

export function prettyModelName(model: string): string {
  const parts = modelTail(model).split("-").filter(Boolean);
  const [stem] = parts;
  if (parts.length > 1 && stem !== undefined && MODEL_NAME_STEMS.includes(stem.toLowerCase()))
    parts.shift();
  const words: string[] = [];
  for (const part of parts) {
    const numeric = /^\d/.test(part);
    const previous = words.at(-1);
    if (numeric && previous !== undefined && /^\d/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
      continue;
    }
    words.push(numeric ? part : `${part.charAt(0).toUpperCase()}${part.slice(1)}`);
  }
  return words.join(" ") || modelTail(model);
}
