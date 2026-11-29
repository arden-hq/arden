import { parseMemoryArtifactHref } from "@/lib/markdown/wikilink";
import { parseLocalFileHref } from "@/lib/navigation/localFileHref";

export type ProseLinkTarget =
  | { readonly kind: "file"; readonly path: string }
  | {
      readonly kind: "memory";
      readonly path: string;
      readonly anchor: string | null;
    }
  | { readonly kind: "unresolved" }
  | { readonly kind: "other" };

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
