import { resolveMemoryPath } from "@/api/memoryPath";
import type { MemoryArtifactSummary, PageLinks } from "@/features/memory/lib/notebookTypes";
import type { WikiLinkHandlers } from "@/lib/markdown/wikilink";
import { MEMORY_LINK_STATUS } from "@/api/memoryArtifactTypes";

export function isMissingArtifactError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.toLowerCase().includes("memory artifact not found")
  );
}

interface ResolvedWikiTarget {
  path: string;
  anchor: string | null;
}

function linkKey(target: string): string {
  const hash = target.indexOf("#");
  if (hash < 0) return target.trim();
  return `${target.slice(0, hash).trim()}#${target.slice(hash + 1).trim()}`;
}

function resolveWikiTarget(links: PageLinks | null, target: string): ResolvedWikiTarget | null {
  if (!links || links.stale) return null;
  const targetKey = linkKey(target);
  const matches = links.outgoing.filter((link) => linkKey(link.target) === targetKey);
  const paths = new Set(
    matches.flatMap((link) =>
      link.status === MEMORY_LINK_STATUS.resolved && link.resolvedPath ? [link.resolvedPath] : []
    )
  );
  const [path] = paths;
  if (
    path === undefined ||
    paths.size !== 1 ||
    matches.some((link) => link.status !== MEMORY_LINK_STATUS.resolved)
  )
    return null;
  const hash = target.indexOf("#");
  const anchor = hash < 0 ? null : target.slice(hash + 1).trim() || null;
  return { path, anchor };
}

export function memoryWikiHandlers(
  links: PageLinks | null,
  artifacts: readonly MemoryArtifactSummary[],
  navigateTo: (path: string, anchor: string | null) => void
): WikiLinkHandlers {
  return {
    exists: (target) => resolveWikiTarget(links, target) !== null,
    resolve: (target) => resolveWikiTarget(links, target)?.path,
    onNavigate: (target) => {
      const resolved = resolveWikiTarget(links, target);
      if (!resolved) return;
      navigateTo(resolved.path, resolved.anchor);
    },
    existsInline: (target) => resolveMemoryPath(artifacts, target) !== undefined,
    onNavigateInline: (target, anchor = null) => {
      const resolved = resolveMemoryPath(artifacts, target);
      if (!resolved) return;
      navigateTo(resolved.path, anchor);
    }
  };
}
