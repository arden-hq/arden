import { useEffect, useRef, useState } from "react";
import { SearchInput } from "@/components/ui/SearchInput";
import { EmptyLine } from "@/components/ui/EmptyLine";
import { FileText } from "@/components/icons";
import { ListRow } from "@/components/ui/ListRow";
import { ICON } from "@/lib/theme/icons";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import { displayTitle } from "@/features/memory/lib/workspaceTree";
import { useDepsChanged } from "@/hooks/useDepsChanged";
import { useScrollFade } from "@/components/ui/scrollFade";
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
}) {
  const resultsRef = useRef<HTMLDivElement>(null);
  useScrollFade(resultsRef, true, open);
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const results = rankSwitcherMatches(artifacts, query, recentPaths);
  const safeHighlighted = Math.min(highlighted, Math.max(0, results.length - 1));

  useEffect(() => {
    panelRef.current
      ?.querySelector('[role="option"][data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [safeHighlighted]);

  const openChanged = useDepsChanged([open]);
  if (openChanged && open) {
    setQuery("");
    setHighlighted(0);
  }
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  return (
    <Palette open={open} onClose={onClose} label="Quick switcher" kind="notes">
      <div ref={panelRef} className="contents">
        <div className="picker-layout__search">
          <SearchInput
            size="command"
            inputRef={inputRef}
            value={query}
            onChange={(next) => {
              setQuery(next);
              setHighlighted(0);
            }}
            placeholder="Jump to note…"
            ariaLabel="Jump to note"
            inputProps={{
              role: "combobox",
              "aria-expanded": true,
              "aria-controls": "memory-quick-switcher-listbox",
              onKeyDown: (event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlighted((index) => Math.min(index + 1, Math.max(0, results.length - 1)));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlighted((index) => Math.max(index - 1, 0));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  const target = results[safeHighlighted];
                  if (target) onSelect(target.path);
                }
              }
            }}
          />
        </div>
        <div
          ref={resultsRef}
          role="listbox"
          id="memory-quick-switcher-listbox"
          aria-label="Notes"
          className="picker-layout__results"
        >
          {results.length === 0 ? (
            <EmptyLine centered>Nothing matches.</EmptyLine>
          ) : (
            results.map((artifact, index) => {
              const segments = artifact.path.split("/");
              const parent = segments.slice(0, -1).join(" › ");
              return (
                <ListRow
                  key={artifact.path}
                  as="button"
                  density="tall"
                  role="option"
                  aria-selected={index === safeHighlighted}
                  selected={index === safeHighlighted}
                  data-active={index === safeHighlighted ? "true" : undefined}
                  onClick={() => onSelect(artifact.path)}
                  onMouseEnter={() => setHighlighted(index)}
                  className="memory-switcher__row"
                  lead={<FileText size={ICON.SM} />}
                  label={displayTitle(artifact)}
                  detail={parent}
                />
              );
            })
          )}
        </div>
      </div>
    </Palette>
  );
}
