import { parseMemoryArtifactHref } from "@/lib/markdown/wikilink";
import { parseLocalFileHref } from "@/lib/navigation/localFileHref";

export const PROSE_LINK_TARGET_KIND = {
  file: "file",
  memory: "memory",
  other: "other",
  unresolved: "unresolved"
} as const;

export type ProseLinkTarget =
  | { readonly kind: typeof PROSE_LINK_TARGET_KIND.file; readonly path: string }
  | {
      readonly kind: typeof PROSE_LINK_TARGET_KIND.memory;
      readonly path: string;
      readonly anchor: string | null;
    }
  | { readonly kind: typeof PROSE_LINK_TARGET_KIND.unresolved }
  | { readonly kind: typeof PROSE_LINK_TARGET_KIND.other };

const SCHEME = /^[a-z][a-z\d+.-]*:/i;

export function resolveProseLinkTarget(
  href: string | undefined,
  isMemoryPage: ((path: string) => boolean) | undefined
): ProseLinkTarget {
  if (!href || href.startsWith("#") || href.startsWith("//")) return { kind: "other" };
  const localPath = parseLocalFileHref(href);
  if (localPath) return { kind: "file", path: localPath };
  if (SCHEME.test(href) || href.startsWith("/")) return { kind: "other" };
  const memory = parseMemoryArtifactHref(href);
  if (memory && isMemoryPage?.(memory.path)) {
    return { kind: "memory", path: memory.path, anchor: memory.anchor };
  }
  return { kind: "unresolved" };
}
