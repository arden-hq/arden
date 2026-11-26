import { WIKI_REPORT_FIELDS } from "@arden-hq/protocol/wiki";
import { Schema } from "effect";
import { type FrontmatterValue } from "@/lib/markdown/frontmatter";

export const PRODUCER_LABELS: Readonly<Record<string, string>> = {
  [WIKI_REPORT_FIELDS.automationId]: "Automation",
  [WIKI_REPORT_FIELDS.runId]: "Run",
  [WIKI_REPORT_FIELDS.period]: "Observation period",
  [WIKI_REPORT_FIELDS.sources]: "Sources",
  [WIKI_REPORT_FIELDS.legacyNote]: "Provenance note"
};

export const PROP_KIND = {
  tags: "tags",
  list: "list",
  map: "map",
  checkbox: "checkbox",
  number: "number",
  date: "date",
  text: "text"
} as const;
export type PropKind = (typeof PROP_KIND)[keyof typeof PROP_KIND];

const TAG_KEYS = new Set(["tags", "aliases"]);

export function propType(key: string, value: FrontmatterValue): PropKind {
  if (TAG_KEYS.has(key)) return "tags";
  if (Array.isArray(value)) return "list";
  if (isMap(value)) return "map";
  if (typeof value === "boolean") return "checkbox";
  if (typeof value === "number") return "number";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) return "date";
  return "text";
}

export const PROP_EDIT_ERROR_ID = "doc-prop-edit-error";

export const parsePropertyJson = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.MutableJson)
);

export function listOf(value: FrontmatterValue | undefined): FrontmatterValue[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

export type FrontmatterMap = { [key: string]: FrontmatterValue };

export function isMap(value: FrontmatterValue | undefined): value is FrontmatterMap {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export const MAX_DEPTH = 3;
