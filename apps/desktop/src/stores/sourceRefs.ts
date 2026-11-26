import { isPublicWebUrl, publicWebUrl } from "@arden-hq/std/url";
import type { SourceRef } from "@/stores/activity-types";
import { isRecord } from "@arden-hq/std/json";
import { PUBLIC_WEB_URL_KIND, WEB_URL_ISSUE } from "@/lib/protocolValues/std-url";

const PROVIDER_MAX_CHARS = 64;
const KIND_MAX_CHARS = 64;
const REF_MAX_CHARS = 2048;
const TITLE_MAX_CHARS = 256;
const SOURCE_REFS_MAX = 50;
const MANAGED_OUTPUT_SOURCE: { readonly provider: "arden"; readonly kind: "managed_output" } = {
  provider: "arden",
  kind: "managed_output"
};

export function normalizeSourceRefs(raw: unknown): SourceRef[] {
  if (!Array.isArray(raw)) return [];

  const normalized: SourceRef[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    if (!isRecord(value)) continue;
    const provider = trimmedString(value.provider);
    const kind = trimmedString(value.kind);
    const ref = trimmedString(value.ref);
    const title = trimmedString(value.title);
    if (
      !provider ||
      codePointLength(provider) > PROVIDER_MAX_CHARS ||
      !kind ||
      codePointLength(kind) > KIND_MAX_CHARS ||
      !ref ||
      codePointLength(ref) > REF_MAX_CHARS ||
      !title
    ) {
      continue;
    }
    if (hasHttpCredentials(ref)) continue;
    if (isManagedOutputSource(provider, kind)) continue;
    const safeTitle = hasHttpCredentials(title) ? ref : title;

    const identity = sourceIdentity(provider, ref);
    if (seen.has(identity)) continue;

    normalized.push({
      provider,
      kind,
      ref,
      title: truncateCodePoints(safeTitle, TITLE_MAX_CHARS)
    });
    seen.add(identity);
    if (normalized.length === SOURCE_REFS_MAX) break;
  }
  return normalized;
}

export function sourceRefsFromToolResultData(data: unknown): SourceRef[] {
  return isRecord(data) ? normalizeSourceRefs(data.source_refs) : [];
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
    const identity = sourceIdentity(source.provider, source.ref);
    if (seen.has(identity)) continue;
    seen.add(identity);
    merged.push(source);
    if (merged.length === SOURCE_REFS_MAX) break;
  }
  return merged;
}

export function browserOpenableSourceUrl(value: unknown): string | undefined {
  const url = trimmedString(value);
  if (!url) return undefined;
  return isPublicWebUrl(url) ? url : undefined;
}

function hasHttpCredentials(value: string): boolean {
  if (!value.includes("@")) return false;
  const page = publicWebUrl(value);
  return page.kind === PUBLIC_WEB_URL_KIND.refused && page.issue === WEB_URL_ISSUE.credentials;
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

function truncateCodePoints(value: string, max: number): string {
  return Array.from(value).slice(0, max).join("");
}

function sourceIdentity(provider: string, ref: string): string {
  return `${provider.length}:${provider}${ref}`;
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() : undefined;
}

function isManagedOutputSource(provider: string, kind: string): boolean {
  return provider === MANAGED_OUTPUT_SOURCE.provider && kind === MANAGED_OUTPUT_SOURCE.kind;
}
