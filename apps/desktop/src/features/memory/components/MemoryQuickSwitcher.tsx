import { useAfterFrames } from "@/lib/react/useFrames";
import { useRef, useState } from "react";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { FileText } from "@/components/icons";
import { PaletteList } from "@/components/ui/PaletteList";
import { ICON } from "@/lib/theme/icons";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { displayTitle } from "@/features/memory/lib/workspaceTree";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { Palette } from "@/components/ui/Palette";

const RESULT_LIMIT = 100;

function isSubsequence(haystack: string, needle: string): boolean {
  let i = 0;
  for (const char of haystack) {
    if (i >= needle.length) break;
    if (char === needle[i]) i += 1;
  }
  return i === needle.length;
}

function rankSwitcherMatches(
  artifacts: MemoryArtifactSummary[],
  query: string,
  recentPaths: string[]
): MemoryArtifactSummary[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const operators = tokens.filter((token) => token.startsWith("folder:") || token.startsWith("@"));
  if (operators.length > 0) {
    artifacts = artifacts.filter((artifact) =>
      operators.every((token) => {
        if (token.startsWith("folder:"))
          return artifact.path.toLowerCase().startsWith(token.slice(7));
        if (token.startsWith("@")) {
          const date = token.slice(1);
          return (
            (artifact.updatedAt ?? "").startsWith(date) ||
            (artifact.createdAt ?? "").startsWith(date)
          );
        }
        return true;
      })
    );
  }
  const trimmed = tokens.filter((token) => !operators.includes(token)).join(" ");
  if (!trimmed) {
    const byPath = new Map(artifacts.map((artifact) => [artifact.path, artifact] as const));
    const seen = new Set<string>();
    const recent: MemoryArtifactSummary[] = [];
    for (const path of recentPaths) {
      const artifact = byPath.get(path);
      if (!artifact || seen.has(path)) continue;
      recent.push(artifact);
      seen.add(path);
    }
    const rest = artifacts
      .filter((artifact) => !seen.has(artifact.path))
      .sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
    return [...recent, ...rest].slice(0, RESULT_LIMIT);
  }

  const needle = trimmed;
  const scored: Array<{ artifact: MemoryArtifactSummary; tier: number }> = [];
  for (const artifact of artifacts) {
    const title = displayTitle(artifact).toLowerCase();
    const haystack = `${title} ${artifact.path.toLowerCase()}`;
    let tier: number | null = null;
    if (title.includes(needle)) tier = 0;
    else if (isSubsequence(haystack, needle)) tier = 1;
    if (tier !== null) scored.push({ artifact, tier });
  }
  scored.sort(
    (a, b) =>
      a.tier - b.tier ||
      displayTitle(a.artifact).length - displayTitle(b.artifact).length ||
      displayTitle(a.artifact).localeCompare(displayTitle(b.artifact))
  );
  return scored.slice(0, RESULT_LIMIT).map((entry) => entry.artifact);
}

export function MemoryQuickSwitcher({
  open,
  artifacts,
  recentPaths,
  onClose,
  onSelect
}: {
  open: boolean;
  artifacts: MemoryArtifactSummary[];
  recentPaths: string[];
  onClose: () => void;
  onSelect: (path: string) => void;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const results = rankSwitcherMatches(artifacts, query, recentPaths);

  const openChanged = useDepsChanged([open]);
  if (openChanged && open) setQuery("");
  useAfterFrames(() => inputRef.current?.focus(), open ? 1 : null);

  return (
    <Palette open={open} onClose={onClose} label="Quick switcher" kind="detailed">
      <PaletteList
        label="Jump to note"
        placeholder="Jump to note…"
        query={query}
        onQueryChange={setQuery}
        inputRef={inputRef}
        listId="memory-quick-switcher-listbox"
        items={results}
        itemKey={(artifact) => artifact.path}
        row={(artifact) => ({
          lead: <FileText size={ICON.SM} />,
          label: displayTitle(artifact),
          detail: artifact.path.split("/").slice(0, -1).join(" › ")
        })}
        onOpen={(artifact) => onSelect(artifact.path)}
        empty={<EmptyLine centered>Nothing matches.</EmptyLine>}
      />
    </Palette>
  );
}
