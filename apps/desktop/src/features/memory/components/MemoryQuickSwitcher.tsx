import { useRef, useState } from "react";
import { FileText } from "@/components/icons";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { Palette } from "@/components/ui/Palette";
import { PaletteList } from "@/components/ui/PaletteList";
import { displayTitle, type MemoryArtifactSummary } from "@/features/memory/lib/memoryModel";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useAfterFrames } from "@/lib/react/useFrames";
import { ICON } from "@/lib/theme/icons";

const RESULT_LIMIT = 100;

function isSubsequence(haystack: string, needle: string): boolean {
  let i = 0;
  for (const ch of haystack) {
    if (i >= needle.length) break;
    if (ch === needle[i]) i += 1;
  }
  return i === needle.length;
}

function rankSwitcherMatches(
  artifacts: MemoryArtifactSummary[],
  query: string,
  recentPaths: string[]
): MemoryArtifactSummary[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const operators = tokens.filter((t) => t.startsWith("folder:") || t.startsWith("@"));
  const pool =
    operators.length === 0
      ? artifacts
      : artifacts.filter((a) =>
          operators.every((t) =>
            t.startsWith("folder:")
              ? a.path.toLowerCase().startsWith(t.slice(7))
              : (a.updatedAt ?? "").startsWith(t.slice(1)) ||
                (a.createdAt ?? "").startsWith(t.slice(1))
          )
        );
  const needle = tokens.filter((t) => !operators.includes(t)).join(" ");
  if (!needle) {
    const byPath = new Map(pool.map((a) => [a.path, a] as const));
    const seen = new Set<string>();
    const recent = recentPaths.flatMap((p) => {
      const a = byPath.get(p);
      if (!a || seen.has(p)) return [];
      seen.add(p);
      return [a];
    });
    const rest = pool
      .filter((a) => !seen.has(a.path))
      .sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
    return [...recent, ...rest].slice(0, RESULT_LIMIT);
  }
  return pool
    .flatMap((artifact) => {
      const title = displayTitle(artifact).toLowerCase();
      let tier: number | null = null;
      if (title.includes(needle)) tier = 0;
      else if (isSubsequence(`${title} ${artifact.path.toLowerCase()}`, needle)) tier = 1;
      return tier === null ? [] : [{ artifact, tier }];
    })
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        displayTitle(a.artifact).length - displayTitle(b.artifact).length ||
        displayTitle(a.artifact).localeCompare(displayTitle(b.artifact))
    )
    .slice(0, RESULT_LIMIT)
    .map((entry) => entry.artifact);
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
  if (useDepsChanged([open]) && open) setQuery("");
  useAfterFrames(() => inputRef.current?.focus(), open ? 1 : null);

  return (
    <Palette open={open} onClose={onClose} label="Quick switcher" kind="detailed">
      <SwitcherList
        artifacts={artifacts}
        recentPaths={recentPaths}
        query={query}
        onQueryChange={setQuery}
        inputRef={inputRef}
        onSelect={onSelect}
      />
    </Palette>
  );
}

function SwitcherList({
  artifacts,
  recentPaths,
  query,
  onQueryChange,
  inputRef,
  onSelect
}: {
  artifacts: MemoryArtifactSummary[];
  recentPaths: string[];
  query: string;
  onQueryChange: (query: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onSelect: (path: string) => void;
}): React.JSX.Element {
  return (
    <PaletteList
      label="Jump to note"
      placeholder="Jump to note…"
      query={query}
      onQueryChange={onQueryChange}
      inputRef={inputRef}
      listId="memory-quick-switcher-listbox"
      items={rankSwitcherMatches(artifacts, query, recentPaths)}
      itemKey={(artifact) => artifact.path}
      row={(artifact) => ({
        lead: <FileText size={ICON.SM} />,
        label: displayTitle(artifact),
        detail: artifact.path.split("/").slice(0, -1).join(" › ")
      })}
      onOpen={(artifact) => onSelect(artifact.path)}
      empty={<EmptyLine centered>Nothing matches.</EmptyLine>}
    />
  );
}
