import { parse, stringify } from "yaml";

const FRONTMATTER = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const KEY_LINE = /^[ \t]*[^\s#:-][^:\n]*:(?:[ \t]|$)/m;

export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };
export type Frontmatter = Record<string, FrontmatterValue>;

export function parseNewPropertyValue(raw: string): FrontmatterValue {
  const value = raw.trim();
  if (/^(true|yes)$/i.test(value)) return true;
  if (/^(false|no)$/i.test(value)) return false;
  if (value.includes(","))
    return value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  return value;
}

export function splitFrontmatter(source: string): { frontmatter: string; body: string } {
  const match = FRONTMATTER.exec(source);
  if (!match) return { frontmatter: "", body: source };
  return { frontmatter: match[0], body: source.slice(match[0].length) };
}

export function withValueAt(
  map: Frontmatter,
  path: readonly string[],
  value: FrontmatterValue | undefined
): Frontmatter {
  const [head, ...rest] = path;
  if (head === undefined) return map;
  const current = map[head];
  const inner =
    typeof current === "object" && current !== null && !Array.isArray(current) ? current : {};
  const next = rest.length === 0 ? value : withValueAt(inner, rest, value);
  if (next === undefined) {
    const copy = { ...map };
    delete copy[head];
    return copy;
  }
  return { ...map, [head]: next };
}

export function serializeFrontmatter(frontmatter: Frontmatter): string {
  if (Object.keys(frontmatter).length === 0) return "";
  return `---\n${stringify(frontmatter, { lineWidth: 0 }).trimEnd()}\n---\n`;
}

export function frontmatterValue(value: unknown): FrontmatterValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(frontmatterValue);
  if (typeof value === "object") {
    const result: Record<string, FrontmatterValue> = {};
    for (const [key, item] of Object.entries(value)) result[key] = frontmatterValue(item);
    return result;
  }
  throw new Error(`Unsupported frontmatter value: ${typeof value}`);
}

export const MARKDOWN_FILE_KIND = {
  invalid: "invalid",
  plain: "plain",
  properties: "properties"
} as const;

export type MarkdownFile =
  | { readonly kind: typeof MARKDOWN_FILE_KIND.plain; readonly body: string }
  | {
      readonly kind: typeof MARKDOWN_FILE_KIND.properties;
      readonly properties: Frontmatter;
      readonly body: string;
    }
  | {
      readonly kind: typeof MARKDOWN_FILE_KIND.invalid;
      readonly yaml: string;
      readonly body: string;
    };

export function parseMarkdownFile(source: string): MarkdownFile {
  const text = source.replace(/^\uFEFF/, "");
  const match = FRONTMATTER.exec(text);
  if (!match) return { kind: "plain", body: text };
  const yaml = match[1] ?? "";
  const body = text.slice(match[0].length);
  let decoded: unknown;
  try {
    decoded = parse(yaml);
  } catch {
    return KEY_LINE.test(yaml) ? { kind: "invalid", yaml, body } : { kind: "plain", body: text };
  }
  if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded))
    return { kind: "plain", body: text };
  try {
    const properties: Frontmatter = {};
    for (const [key, value] of Object.entries(decoded)) properties[key] = frontmatterValue(value);
    return { kind: "properties", properties, body };
  } catch {
    return { kind: "invalid", yaml, body };
  }
}

export function frontmatterValueText(value: FrontmatterValue): string {
  if (Array.isArray(value)) return value.map(frontmatterValueText).join(", ");
  return typeof value === "object" && value != null ? JSON.stringify(value) : String(value);
}
