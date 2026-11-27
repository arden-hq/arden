import { isPublicWebUrl, publicWebUrl } from "@arden-hq/std/url";
import type { SourceRef } from "@/stores/activity-types";
import { isRecord } from "@arden-hq/std/json";

const PROVIDER_MAX_CHARS = 64;
const KIND_MAX_CHARS = 64;
const REF_MAX_CHARS = 2048;
const TITLE_MAX_CHARS = 256;
const SOURCE_REFS_MAX = 50;

export function normalizeSourceRefs(raw: unknown): SourceRef[] {
  if (!Array.isArray(raw)) return [];
  const normalized: SourceRef[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const provider = typeof value.provider === "string" ? value.provider.trim() : undefined;
    const kind = typeof value.kind === "string" ? value.kind.trim() : undefined;
    const ref = typeof value.ref === "string" ? value.ref.trim() : undefined;
    const title = typeof value.title === "string" ? value.title.trim() : undefined;
    if (
      !provider ||
      Array.from(provider).length > PROVIDER_MAX_CHARS ||
      !kind ||
      Array.from(kind).length > KIND_MAX_CHARS ||
      !ref ||
      Array.from(ref).length > REF_MAX_CHARS ||
      !title ||
      hasHttpCredentials(ref) ||
      (provider === "arden" && kind === "managed_output")
    ) {
      continue;
    }
    const id = `${provider.length}:${provider}${ref}`;
    if (seen.has(id)) continue;
    seen.add(id);
    normalized.push({
      provider,
      kind,
      ref,
      title: Array.from(hasHttpCredentials(title) ? ref : title)
        .slice(0, TITLE_MAX_CHARS)
        .join("")
    });
    if (normalized.length === SOURCE_REFS_MAX) break;
  }
  return normalized;
}

export function mergeSourceRefs(
  first: readonly SourceRef[],
  second: readonly SourceRef[] | undefined
): SourceRef[];
export function mergeSourceRefs(
  first: readonly SourceRef[] | undefined,
  second: readonly SourceRef[] | undefined
): SourceRef[] | undefined;
export function mergeSourceRefs(
  first: readonly SourceRef[] | undefined,
  second: readonly SourceRef[] | undefined
): SourceRef[] | undefined {
  if (first === undefined && second === undefined) return undefined;
  const merged: SourceRef[] = [];
  const seen = new Set<string>();
  for (const source of [...(first ?? []), ...(second ?? [])]) {
    const id = `${source.provider.length}:${source.provider}${source.ref}`;
    if (seen.has(id)) continue;
    seen.add(id);
    merged.push(source);
    if (merged.length === SOURCE_REFS_MAX) break;
  }
  return merged;
}

export function browserOpenableSourceUrl(value: unknown): string | undefined {
  const url = typeof value === "string" ? value.trim() : undefined;
  return url && isPublicWebUrl(url) ? url : undefined;
}

function hasHttpCredentials(value: string): boolean {
  if (!value.includes("@")) return false;
  const page = publicWebUrl(value);
  return page.kind === "refused" && page.issue === "credentials";
}
