import type { ValueTable } from "@/lib/valueTable";
import { decodeJsonText } from "@/lib/data/jsonText";
import { VISUALIZATION_MODE } from "@/lib/protocolValues/visualizations";

export interface VisualizationReference {
  readonly ref: string;
  readonly title: string;
  readonly summary: string;
  readonly mode: "normal" | "wide";
}

export type VisualizationProsePart =
  | { readonly kind: "markdown"; readonly content: string }
  | { readonly kind: "visualization"; readonly reference: VisualizationReference };

export const VISUALIZATION_PROSE_PART_KIND: ValueTable<VisualizationProsePart["kind"]> = {
  visualization: "visualization",
  markdown: "markdown"
};

const REFERENCE_LINE = /^\s*visualize(.+)\s*$/;
const REFERENCE_ID = /^viz-[a-f0-9]{32}$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

const parseVisualizationReference = (line: string): VisualizationReference | null => {
  const match = REFERENCE_LINE.exec(line);
  if (!match?.[1]) return null;
  try {
    const value = decodeJsonText(match[1]);
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (
      typeof record.ref !== "string" ||
      !REFERENCE_ID.test(record.ref) ||
      typeof record.title !== "string" ||
      typeof record.summary !== "string" ||
      (record.mode !== VISUALIZATION_MODE.normal && record.mode !== VISUALIZATION_MODE.wide) ||
      Object.keys(record).some((key) => !["ref", "title", "summary", "mode"].includes(key))
    )
      return null;
    return {
      ref: record.ref,
      title: record.title.slice(0, 200),
      summary: record.summary.slice(0, 500),
      mode: record.mode
    };
  } catch {
    return null;
  }
};

export const splitVisualizationProse = (content: string): readonly VisualizationProsePart[] => {
  const lines = content.split("\n");
  const parts: VisualizationProsePart[] = [];
  let markdown: string[] = [];
  let fence: { readonly marker: string; readonly length: number } | null = null;
  const flush = () => {
    if (markdown.length === 0) return;
    parts.push({ kind: "markdown", content: markdown.join("\n") });
    markdown = [];
  };
  for (const line of lines) {
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch?.[1]) {
      const marker = fenceMatch[1][0] ?? "`";
      if (fence === null) fence = { marker, length: fenceMatch[1].length };
      else if (marker === fence.marker && fenceMatch[1].length >= fence.length) fence = null;
      markdown.push(line);
      continue;
    }
    const reference = fence === null ? parseVisualizationReference(line) : null;
    if (reference === null) {
      markdown.push(line);
      continue;
    }
    flush();
    parts.push({ kind: "visualization", reference });
  }
  flush();
  return parts;
};
