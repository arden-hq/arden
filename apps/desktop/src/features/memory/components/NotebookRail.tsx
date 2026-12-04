import { markdownWords } from "@arden-hq/protocol/chat";
import FolderOpenIcon from "@hugeicons/core-free-icons/FolderOpenIcon";
import {
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from "react";
import { keptWikiPageRank } from "@/api/wiki";
import { FileText, Folder, Icon, Notebook01, Search } from "@/components/icons";
import { Section } from "@/components/layout/Layout";
import { RailList } from "@/components/layout/RailList";
import { RailContent, RailPlaceHead } from "@/components/layout/RailPlace";
import {
  RailNoteRow,
  RailNotes,
  RailTree,
  RailTreeChildren,
  RailTreeRow
} from "@/components/layout/RailTree";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Button } from "@/components/ui/Button";
import { Collapse } from "@/components/ui/Collapse";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Empty } from "@/components/ui/EmptyState";
import { ListError, ListSkeleton } from "@/components/ui/ListColumn";
import { SearchInput } from "@/components/ui/SearchInput";
import { createTabs } from "@/components/ui/Tabs";
import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { RailRow, RailSearchLabel, RailSearchMeta } from "@/components/workspace/RailRow";
import {
  displayTitle,
  filesLabel,
  filesOrder,
  folderLabel,
  isReadme,
  noteCardDate,
  noteDateGroup,
  stripCites,
  withoutTitleDate,
  type MemoryArtifactSummary,
  type MemoryRailMode,
  type WorkspaceDir
} from "@/features/memory/lib/memoryModel";
import { readStored, writeStored } from "@/lib/data/storage";
import { setDragPayload } from "@/lib/dom/drag";
import { afterFrames } from "@/lib/dom/schedule";
import type { MenuEntry } from "@/lib/menu/model";
import { entityHref } from "@/lib/navigation/entityReferences";
import { useAfterLayout } from "@/lib/react/observeLayout";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";

const OPEN_FOLDERS_KEY = "arden.desktop.memory.files.open";
const NOTEBOOK_COLLAPSED_KEY = "arden.desktop.memory.notebook.collapsed";
const FOLDER_PAGE_CAP = 8;
const { Tabs } = createTabs<MemoryRailMode>();

const loadStringSet = (key: string) =>
  new Set(
    readStored(key, (v) =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : undefined
    )
  );
const normalizeSearch = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();
const summaryLine = (a: MemoryArtifactSummary) =>
  markdownWords(stripCites(a.snippet ?? a.summary ?? ""))
    .replace(
      /\s*\((?:from [a-z0-9_.:-]+(?: \+ [a-z0-9_.:-]+)*|inferred(?: \+ [a-z0-9_.:-]+)*)\)/g,
      ""
    )
    .trim();

function toggleStoredSet(
  setter: React.Dispatch<React.SetStateAction<Set<string>>>,
  key: string,
  item: string
) {
  setter((cur) => {
    const next = new Set(cur);
    if (!next.delete(item)) next.add(item);
    writeStored(key, [...next]);
    return next;
  });
}

export function NotebookRail({
  mode,
  tree,
  allNotes,
  selectedPath,
  loading,
  error,
  rebuilding,
  navigationDisabled,
  onModeChange,
  onSelect,
  onRetry,
  onRebuild,
  pageMenu
}: {
  mode: MemoryRailMode;
  tree: WorkspaceDir;
  allNotes: MemoryArtifactSummary[];
  selectedPath: string | null;
  loading: boolean;
  error: string | null;
  rebuilding: boolean;
  navigationDisabled: boolean;
  onModeChange: (mode: MemoryRailMode) => void;
  onSelect: (path: string) => void;
  onRetry: () => void;
  onRebuild: () => void;
  pageMenu: (artifact: MemoryArtifactSummary, open: () => void) => MenuEntry[];
}): React.JSX.Element {
  const [openFolders, setOpenFolders] = useState(() => loadStringSet(OPEN_FOLDERS_KEY));
  const [shownWhole, setShownWhole] = useState(() => new Set<string>());
  const [closedGroups, setClosedGroups] = useState(() => loadStringSet(NOTEBOOK_COLLAPSED_KEY));
  const [fileContextMenu, setFileContextMenu] = useState<
    (ContextMenuPosition & { artifact: MemoryArtifactSummary }) | null
  >(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const spaceNames = useStore((s) => s.spaces.overview?.spaces);
  const spaceTitles = useMemo(() => (spaceNames ?? []).map((s) => s.title), [spaceNames]);
  const empty = tree.dirs.length === 0 && tree.files.length === 0;
  const deferredQuery = useDeferredValue(searchQuery);
  const searchTokens = useMemo(
    () => normalizeSearch(deferredQuery.trim()).split(/\s+/).filter(Boolean),
    [deferredQuery]
  );
  const searchResults = useMemo(
    () =>
      searchTokens.length === 0
        ? []
        : allNotes
            .filter((a) => {
              const s = normalizeSearch(`${displayTitle(a)} ${a.path}`);
              return searchTokens.every((t) => s.includes(t));
            })
            .sort((a, b) => a.path.localeCompare(b.path))
            .slice(0, 30),
    [allNotes, searchTokens]
  );

  useAfterLayout(() => {
    if (!selectedPath) return;
    const ancestors = selectedPath
      .split("/")
      .slice(0, -1)
      .map((_, i, parts) => `${parts.slice(0, i + 1).join("/")}/`);
    setOpenFolders((cur) => {
      if (ancestors.every((a) => cur.has(a))) return cur;
      const next = new Set([...cur, ...ancestors]);
      writeStored(OPEN_FOLDERS_KEY, [...next]);
      return next;
    });
    const parent = ancestors.at(-1);
    const siblings = parent
      ? filesOrder(
          allNotes.filter(
            (a) => a.path.startsWith(parent) && !a.path.slice(parent.length).includes("/")
          )
        )
      : [];
    if (
      parent &&
      siblings.length > FOLDER_PAGE_CAP + 1 &&
      siblings.findIndex((a) => a.path === selectedPath) >= FOLDER_PAGE_CAP
    )
      setShownWhole((cur) => (cur.has(parent) ? cur : new Set([...cur, parent])));
    return afterFrames(1, () => {
      scrollerRef.current
        ?.querySelector<HTMLElement>(`[data-memory-entry="${CSS.escape(selectedPath)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
  }, [allNotes, mode, selectedPath]);

  const pageProps = (artifact: MemoryArtifactSummary) => ({
    type: "button" as const,
    draggable: true as const,
    onDragStart: (event: React.DragEvent) => {
      const label = displayTitle(artifact);
      setDragPayload(
        event.dataTransfer,
        [{ kind: "ref", label, href: entityHref("memory", artifact.path) }],
        label
      );
    },
    disabled: navigationDisabled,
    "data-memory-entry": artifact.path,
    "aria-current": selectedPath === artifact.path ? ("page" as const) : undefined,
    onClick: () => onSelect(artifact.path),
    onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
      event.preventDefault();
      if (!navigationDisabled) setFileContextMenu({ artifact, ...menuAtPointer(event) });
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!isMenuKey(event)) return;
      event.preventDefault();
      if (!navigationDisabled) setFileContextMenu({ artifact, ...menuAtRow(event.currentTarget) });
    }
  });

  const notebookGroups = useMemo(() => buildNotebookGroups(allNotes), [allNotes]);
  const orderedPages = useMemo(() => orderPagesByDir(tree), [tree]);
  const pagesOf = (dir: WorkspaceDir) => orderedPages.get(dir) ?? filesOrder(dir.files);

  const pageRow = (artifact: MemoryArtifactSummary, depth: number, overview = false) => (
    <RailTreeRow
      key={artifact.path}
      {...pageProps(artifact)}
      title={displayTitle(artifact)}
      depth={depth}
      kind={overview ? "overview" : "page"}
      mark={<FileText size={ICON.MD} />}
    >
      {overview ? "Overview" : filesLabel(artifact)}
    </RailTreeRow>
  );

  const renderFolder = (dir: WorkspaceDir, depth: number): ReactNode => {
    const open = openFolders.has(dir.path);
    const readme = dir.files.find((a) => isReadme(a.path));
    const pages = pagesOf(dir);
    const capped = pages.length > FOLDER_PAGE_CAP + 1 && !shownWhole.has(dir.path);
    return (
      <div key={dir.path} className="memory-folder" data-memory-directory={dir.path}>
        <RailTreeRow
          kind="folder"
          depth={depth}
          aria-expanded={open}
          onClick={() => toggleStoredSet(setOpenFolders, OPEN_FOLDERS_KEY, dir.path)}
          mark={open ? <Icon icon={FolderOpenIcon} size={ICON.MD} /> : <Folder size={ICON.MD} />}
        >
          {folderLabel(dir.name, spaceTitles)}
        </RailTreeRow>
        <Collapse open={open} mode="height" lazy>
          <FolderBody
            render={() => (
              <RailTreeChildren depth={depth}>
                {readme && pageRow(readme, depth + 1, true)}
                {dir.dirs.map((child) => renderFolder(child, depth + 1))}
                {(capped ? pages.slice(0, FOLDER_PAGE_CAP) : pages).map((a) =>
                  pageRow(a, depth + 1)
                )}
                {capped && (
                  <RailTreeRow
                    kind="more"
                    depth={depth + 1}
                    onClick={() => setShownWhole((cur) => new Set([...cur, dir.path]))}
                  >
                    {pages.length - FOLDER_PAGE_CAP} more pages
                  </RailTreeRow>
                )}
              </RailTreeChildren>
            )}
          />
        </Collapse>
      </div>
    );
  };

  const body = (): ReactNode => {
    if (loading && empty)
      return (
        <RailContent kind="loading">
          <ListSkeleton />
        </RailContent>
      );
    if (error)
      return (
        <RailContent kind="state">
          <ListError title="Couldn’t load memory notes" message={error} onRetry={onRetry} />
        </RailContent>
      );
    if (empty)
      return (
        <RailContent kind="state">
          <Empty
            icon={FileText}
            action={
              <Button variant="ghost" size="sm" onClick={onRebuild} disabled={rebuilding}>
                {rebuilding ? "Refreshing…" : "Refresh"}
              </Button>
            }
          >
            No memory notes yet
          </Empty>
        </RailContent>
      );
    if (searchOpen) {
      if (searchTokens.length === 0) return <RailContent>Type to search page titles</RailContent>;
      if (searchResults.length === 0)
        return <RailContent>Nothing matches “{deferredQuery.trim()}”</RailContent>;
      return (
        <RailList label="Memory search results">
          {searchResults.map((artifact) => {
            const title = displayTitle(artifact);
            const top = artifact.path.includes("/") ? (artifact.path.split("/")[0] ?? "") : "";
            return (
              <RailRow
                key={artifact.path}
                bind={pageProps(artifact)}
                active={selectedPath === artifact.path}
                title={title}
                look="memoryResult"
                mark={<FileText size={ICON.SM} />}
                label={
                  <RailSearchLabel
                    text={title}
                    normalizedText={normalizeSearch(title)}
                    query={searchTokens[0]}
                  />
                }
                trailing={
                  <RailSearchMeta>{top ? folderLabel(top, spaceTitles) : "Pages"}</RailSearchMeta>
                }
              />
            );
          })}
        </RailList>
      );
    }
    if (mode === "files") {
      const rootPages = pagesOf(tree);
      const kept = rootPages
        .filter((a) => keptWikiPageRank(a.path) >= 0)
        .sort((a, b) => keptWikiPageRank(a.path) - keptWikiPageRank(b.path));
      return (
        <RailTree>
          {kept.map((a) => pageRow(a, 0))}
          {tree.dirs.map((dir) => renderFolder(dir, 0))}
          {rootPages.filter((a) => keptWikiPageRank(a.path) < 0).map((a) => pageRow(a, 0))}
        </RailTree>
      );
    }
    return (
      <div className="memory-notebook" data-memory-notebook-list>
        <RailList kind="sections">
          {notebookGroups.map((group) => (
            <div key={group.label} data-memory-note-group={group.label}>
              <Section
                label={group.label}
                variant="rail"
                fold={{
                  open: !closedGroups.has(group.label),
                  onOpenChange: () =>
                    toggleStoredSet(setClosedGroups, NOTEBOOK_COLLAPSED_KEY, group.label)
                }}
              >
                <RailNotes>
                  {group.notes.map(({ artifact, date, preview }) => (
                    <RailNoteRow
                      key={artifact.path}
                      {...pageProps(artifact)}
                      tooltip={displayTitle(artifact)}
                      label={withoutTitleDate(displayTitle(artifact))}
                      date={date}
                      preview={preview}
                    />
                  ))}
                </RailNotes>
              </Section>
            </div>
          ))}
        </RailList>
      </div>
    );
  };

  return (
    <div className="memory-place">
      <RailPlaceHead
        density="controls"
        content={
          searchOpen
            ? {
                kind: "search",
                swapKey: "search",
                children: (
                  <SearchInput
                    inputRef={searchInputRef}
                    value={searchQuery}
                    onChange={setSearchQuery}
                    placeholder="Find a page"
                    onClose={() => {
                      setSearchOpen(false);
                      setSearchQuery("");
                      afterFrames(1, () => searchButtonRef.current?.focus());
                    }}
                  />
                )
              }
            : {
                kind: "controls",
                swapKey: "modes",
                children: (
                  <Tabs
                    variant="pill"
                    label="Memory view"
                    value={mode}
                    onChange={onModeChange}
                    options={[
                      {
                        value: "files",
                        label: "Files",
                        icon: <Folder size={ICON.SM} aria-hidden />,
                        disabled: navigationDisabled
                      },
                      {
                        value: "notebook",
                        label: "Notebook",
                        icon: <Notebook01 size={ICON.SM} aria-hidden />,
                        disabled: navigationDisabled
                      }
                    ]}
                  />
                )
              }
        }
        end={
          searchOpen
            ? undefined
            : {
                kind: "icon",
                node: (
                  <Button
                    iconOnly
                    ref={searchButtonRef}
                    size="md"
                    aria-label="Find a page"
                    title="Find"
                    disabled={navigationDisabled}
                    onClick={() => {
                      setSearchOpen(true);
                      afterFrames(1, () => searchInputRef.current?.focus());
                    }}
                  >
                    <Search size={ICON.MD} />
                  </Button>
                )
              }
        }
      />
      <EdgeScroll ref={scrollerRef} look="memoryRail">
        <BlurSwap variant="block" swapKey={searchOpen ? "search" : mode}>
          {body()}
        </BlurSwap>
      </EdgeScroll>
      <ContextMenu
        state={fileContextMenu}
        onClose={() => setFileContextMenu(null)}
        entries={
          fileContextMenu
            ? pageMenu(fileContextMenu.artifact, () => onSelect(fileContextMenu.artifact.path))
            : []
        }
      />
    </div>
  );
}

function FolderBody({ render }: { render: () => ReactNode }): ReactNode {
  return render();
}

function orderPagesByDir(tree: WorkspaceDir): Map<WorkspaceDir, MemoryArtifactSummary[]> {
  const ordered = new Map<WorkspaceDir, MemoryArtifactSummary[]>();
  const visit = (dir: WorkspaceDir) => {
    ordered.set(dir, filesOrder(dir.files));
    for (const child of dir.dirs) visit(child);
  };
  visit(tree);
  return ordered;
}

function buildNotebookGroups(allNotes: ReadonlyArray<MemoryArtifactSummary>) {
  const now = new Date();
  const sorted = [...allNotes].sort(
    (a, b) =>
      (b.updatedAt ?? b.createdAt ?? "").localeCompare(a.updatedAt ?? a.createdAt ?? "") ||
      displayTitle(a).localeCompare(displayTitle(b))
  );
  const groups: {
    label: string;
    notes: { artifact: MemoryArtifactSummary; date: string; preview: string }[];
  }[] = [];
  for (const artifact of sorted) {
    const at = artifact.updatedAt ?? artifact.createdAt;
    const label = noteDateGroup(at, now);
    const note = { artifact, date: noteCardDate(at, now), preview: summaryLine(artifact) };
    const open = groups.at(-1);
    if (open?.label === label) open.notes.push(note);
    else groups.push({ label, notes: [note] });
  }
  return groups;
}
