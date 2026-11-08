import type { VisualizationLibrary } from "@arden-hq/protocol";
import type { VisualizationLibrarySources } from "./srcdoc";

export async function loadVisualizationLibrarySources(
  libraries: ReadonlyArray<VisualizationLibrary>
): Promise<VisualizationLibrarySources> {
  if (!libraries.includes("d3")) return {};
  const { D3_SOURCE } = await import("./d3Source");
  return { d3: D3_SOURCE };
}

export async function loadVisualizationFontFaces(): Promise<string> {
  const { VISUALIZATION_FONT_FACES } = await import("./fontSource");
  return VISUALIZATION_FONT_FACES;
}
