import { isMenuKey, menuAtPointer, menuAtRow } from "@/components/ui/rowMenu";
import { RailPlaceHead, RailContent } from "@/components/layout/RailPlace";
import {
  RailTree,
  RailTreeChildren,
  RailTreeRow,
  RailNotes,
  RailNoteRow
} from "@/components/layout/RailTree";
import { markdownWords } from "@arden-hq/protocol/chat";
import { createTabs } from "@/components/ui/Tabs";
import type { MenuEntry } from "@/lib/menu/model";
import { SearchInput } from "@/components/ui/SearchInput";
import { ROW_REACH } from "@/components/ui/ListRow";
import { readStored, writeStored } from "@/lib/data/storage";
import { setDragPayload } from "@/lib/dom/drag";
import { entityHref } from "@/lib/navigation/entityReferences";
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode
} from "react";
import FolderOpenIcon from "@hugeicons/core-free-icons/FolderOpenIcon";
import { FileText, Folder, Icon, Notebook01, Search } from "@/components/icons";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Collapse } from "@/components/ui/Collapse";
import { Empty } from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/Button";
import { ListError, ListSkeleton } from "@/components/ui/ListColumn";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { stripCites } from "@/features/memory/lib/format";
import { keptWikiPageRank } from "@/api/wiki";
import type { MemoryArtifactSummary } from "@/features/memory/lib/notebookTypes";
import {
  displayTitle,
  filesLabel,
  filesOrder,
  folderLabel,
  isReadme,
  noteCardDate,
  noteDateGroup,
  withoutTitleDate,
  type WorkspaceDir
} from "@/features/memory/lib/workspaceTree";
import type { MemoryRailMode } from "@/features/memory/components/notebookRailMode";
import { RailRow } from "@/components/workspace/RailRow";
import { RailList } from "@/components/layout/RailList";
import { Section } from "@/components/layout/Layout";
import { EdgeScroll } from "@/components/ui/EdgeScroll";

const { Tabs } = createTabs<MemoryRailMode>();

function memoryDrag(artifact: Pick<MemoryArtifactSummary, "path" | "title">) {
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent) => {
      const label = displayTitle(artifact);
      setDragPayload(
        event.dataTransfer,
        [{ kind: "ref", label, href: entityHref("memory", artifact.path) }],
        label
      );
    }
  };
}

const OPEN_FOLDERS_KEY = "arden.desktop.memory.files.open";
const NOTEBOOK_COLLAPSED_KEY = "arden.desktop.memory.notebook.collapsed";
const FOLDER_PAGE_CAP = 8;
const SEARCH_RESULT_CAP = 30;

interface FileContextMenuState extends ContextMenuPosition {
  artifact: MemoryArtifactSummary;
}

function loadStringSet(key: string): Set<string> {
  const stored = readStored(key, (parsed) =>
    Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : undefined
  );
  return new Set(stored);
}

function persistStringSet(key: string, value: Set<string>): void {
  writeStored(key, [...value]);
}

function normalizeSearchText(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase();
}

function matchesSearch(artifact: MemoryArtifactSummary, tokens: string[]): boolean {
  const searchable = normalizeSearchText(`${displayTitle(artifact)} ${artifact.path}`);
  return tokens.every((token) => searchable.includes(token));
}

function ancestorsOf(path: string): string[] {
  return path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => `${parts.slice(0, index + 1).join("/")}/`);
}

function summaryLine(artifact: MemoryArtifactSummary): string {
  return (
    markdownWords(stripCites(artifact.snippet ?? artifact.summary ?? ""))
      // The synthesizer's `(from chat)` tags render as chips in the page. Here
      // they would eat a third of the two visible lines.
      .replace(
        /\s*\((?:from [a-z0-9_.:-]+(?: \+ [a-z0-9_.:-]+)*|inferred(?: \+ [a-z0-9_.:-]+)*)\)/g,
        ""
      )
      .trim()
  );
}

function highlight(title: string, word: string | undefined): ReactNode {
  if (!word) return title;
  const index = normalizeSearchText(title).indexOf(word);
  if (index < 0) return title;
  return (
    <>
      {title.slice(0, index)}
      <b className="memory-search__hit">{title.slice(index, index + word.length)}</b>
      {title.slice(index + word.length)}
    </>
  );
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
}) {
  const [openFolders, setOpenFolders] = useState<Set<string>>(() =>
    loadStringSet(OPEN_FOLDERS_KEY)
  );
  const [shownWhole, setShownWhole] = useState<Set<string>>(() => new Set());
  const [closedGroups, setClosedGroups] = useState<Set<string>>(() =>
    loadStringSet(NOTEBOOK_COLLAPSED_KEY)
  );
  const [fileContextMenu, setFileContextMenu] = useState<FileContextMenuState | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const scrollerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const spaceNames = useStore((s) => s.spaces.overview?.spaces);
  const spaceTitles = useMemo(() => (spaceNames ?? []).map((space) => space.title), [spaceNames]);
  const empty = tree.dirs.length === 0 && tree.files.length === 0;
  const deferredQuery = useDeferredValue(searchQuery);
  const searchTokens = useMemo(
    () => normalizeSearchText(deferredQuery.trim()).split(/\s+/).filter(Boolean),
    [deferredQuery]
  );
  const searchResults = useMemo(
    () =>
      searchTokens.length === 0
        ? []
        : allNotes
            .filter((artifact) => matchesSearch(artifact, searchTokens))
            .sort((left, right) => left.path.localeCompare(right.path))
            .slice(0, SEARCH_RESULT_CAP),
    [allNotes, searchTokens]
  );

  useEffect(() => {
    if (!selectedPath) return;
    const ancestors = ancestorsOf(selectedPath);
    // oxlint-disable-next-line react-hooks-js/set-state-in-effect -- revealing the page opens its folders (and stores them), shows a long folder whole and schedules a scroll frame in one step
    setOpenFolders((current) => {
      if (ancestors.every((ancestor) => current.has(ancestor))) return current;
      const next = new Set([...current, ...ancestors]);
      persistStringSet(OPEN_FOLDERS_KEY, next);
      return next;
    });
    const parent = ancestors.at(-1);
    const siblings =
      parent === undefined
        ? []
        : filesOrder(
            allNotes.filter(
              (artifact) =>
                artifact.path.startsWith(parent) &&
                !artifact.path.slice(parent.length).includes("/")
            )
          );
    const hidden =
      siblings.length > FOLDER_PAGE_CAP + 1 &&
      siblings.findIndex((artifact) => artifact.path === selectedPath) >= FOLDER_PAGE_CAP;
    if (parent !== undefined && hidden)
      setShownWhole((current) => (current.has(parent) ? current : new Set([...current, parent])));
    const frame = requestAnimationFrame(() => {
      scrollerRef.current
        ?.querySelector<HTMLElement>(`[data-memory-entry="${CSS.escape(selectedPath)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [allNotes, mode, selectedPath]);

  const toggleFolder = (path: string) => {
    setOpenFolders((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      persistStringSet(OPEN_FOLDERS_KEY, next);
      return next;
    });
  };

  const toggleGroup = (label: string) => {
    setClosedGroups((current) => {
      const next = new Set(current);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      persistStringSet(NOTEBOOK_COLLAPSED_KEY, next);
      return next;
    });
  };

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
    requestAnimationFrame(() => searchButtonRef.current?.focus());
  };

  const openFileContextMenu = useCallback(
    (artifact: MemoryArtifactSummary, at: ContextMenuPosition) => {
      if (navigationDisabled) return;
      setFileContextMenu({ artifact, ...at });
    },
    [navigationDisabled]
  );

  const pageProps = useCallback(
    (artifact: MemoryArtifactSummary) => ({
      type: "button" as const,
      ...memoryDrag(artifact),
      disabled: navigationDisabled,
      "data-memory-entry": artifact.path,
      "aria-current": selectedPath === artifact.path ? ("page" as const) : undefined,
      onClick: () => onSelect(artifact.path),
      onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault();
        openFileContextMenu(artifact, menuAtPointer(event));
      },
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (!isMenuKey(event)) return;
        event.preventDefault();
        openFileContextMenu(artifact, menuAtRow(event.currentTarget));
      }
    }),
    [navigationDisabled, onSelect, openFileContextMenu, selectedPath]
  );

  const files = useMemo(() => {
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

    const folder = (dir: WorkspaceDir, depth: number): ReactNode => {
      const open = openFolders.has(dir.path);
      const label = folderLabel(dir.name, spaceTitles);
      const readme = dir.files.find((artifact) => isReadme(artifact.path));
      const pages = filesOrder(dir.files);
      const capped = pages.length > FOLDER_PAGE_CAP + 1 && !shownWhole.has(dir.path);
      const shown = capped ? pages.slice(0, FOLDER_PAGE_CAP) : pages;
      return (
        <div key={dir.path} className="memory-folder" data-memory-directory={dir.path}>
          <RailTreeRow
            kind="folder"
            depth={depth}
            aria-expanded={open}
            onClick={() => toggleFolder(dir.path)}
            mark={open ? <Icon icon={FolderOpenIcon} size={ICON.MD} /> : <Folder size={ICON.MD} />}
          >
            {label}
          </RailTreeRow>
          {/* The owner opens these tens of times a day, so the children ride
           * the house disclosure spring; Collapse hides the panel once it
           * settles closed, which keeps closed rows out of the tab order. */}
          <Collapse open={open} mode="height">
            <RailTreeChildren depth={depth}>
              {readme && pageRow(readme, depth + 1, true)}
              {dir.dirs.map((child) => folder(child, depth + 1))}
              {shown.map((artifact) => pageRow(artifact, depth + 1))}
              {capped && (
                <RailTreeRow
                  kind="more"
                  depth={depth + 1}
                  onClick={() => setShownWhole((current) => new Set([...current, dir.path]))}
                >
                  {pages.length - FOLDER_PAGE_CAP} more pages
                </RailTreeRow>
              )}
            </RailTreeChildren>
          </Collapse>
        </div>
      );
    };

    const rootPages = filesOrder(tree.files);
    const kept = rootPages
      .filter((artifact) => keptWikiPageRank(artifact.path) >= 0)
      .sort((left, right) => keptWikiPageRank(left.path) - keptWikiPageRank(right.path));
    return (
      <RailTree>
        {kept.map((artifact) => pageRow(artifact, 0))}
        {tree.dirs.map((dir) => folder(dir, 0))}
        {rootPages
          .filter((artifact) => keptWikiPageRank(artifact.path) < 0)
          .map((artifact) => pageRow(artifact, 0))}
      </RailTree>
    );
  }, [spaceTitles, openFolders, pageProps, shownWhole, tree]);

  const notebookGroups = useMemo(() => {
    const now = new Date();
    const sorted = [...allNotes].sort((left, right) => {
      const updated = (right.updatedAt ?? right.createdAt ?? "").localeCompare(
        left.updatedAt ?? left.createdAt ?? ""
      );
      return updated || displayTitle(left).localeCompare(displayTitle(right));
    });
    const groups: { label: string; notes: { artifact: MemoryArtifactSummary; date: string }[] }[] =
      [];
    for (const artifact of sorted) {
      const at = artifact.updatedAt ?? artifact.createdAt;
      const label = noteDateGroup(at, now);
      const note = { artifact, date: noteCardDate(at, now) };
      const open = groups.at(-1);
      if (open?.label === label) open.notes.push(note);
      else groups.push({ label, notes: [note] });
    }
    return groups;
  }, [allNotes]);

  const notebook = useMemo(
    () => (
      <div className="memory-notebook" data-memory-notebook-list>
        <RailList kind="sections">
          {notebookGroups.map((group) => {
            const closed = closedGroups.has(group.label);
            return (
              <div key={group.label} data-memory-note-group={group.label}>
                <Section
                  label={group.label}
                  variant="rail"
                  fold={{ open: !closed, onOpenChange: () => toggleGroup(group.label) }}
                >
                  <RailNotes>
                    {group.notes.map(({ artifact, date }) => {
                      const preview = summaryLine(artifact);
                      return (
                        <RailNoteRow
                          key={artifact.path}
                          {...pageProps(artifact)}
                          tooltip={displayTitle(artifact)}
                          label={withoutTitleDate(displayTitle(artifact))}
                          date={date}
                          preview={preview}
                        />
                      );
                    })}
                  </RailNotes>
                </Section>
              </div>
            );
          })}
        </RailList>
      </div>
    ),
    [closedGroups, notebookGroups, pageProps]
  );

  const searchList = (): ReactNode => {
    if (searchTokens.length === 0) return <RailContent>Type to search page titles</RailContent>;
    if (searchResults.length === 0)
      return <RailContent>Nothing matches “{deferredQuery.trim()}”</RailContent>;
    return (
      <RailList label="Memory search results">
        {searchResults.map((artifact) => {
          const top = artifact.path.includes("/") ? (artifact.path.split("/")[0] ?? "") : "";
          return (
            <RailRow
              key={artifact.path}
              {...pageProps(artifact)}
              active={selectedPath === artifact.path}
              title={displayTitle(artifact)}
              className="memory-search__row"
              mark={<FileText size={ICON.SM} />}
              label={highlight(displayTitle(artifact), searchTokens[0])}
              trailing={
                <span className="memory-search__where">
                  {top ? folderLabel(top, spaceTitles) : "Pages"}
                </span>
              }
            />
          );
        })}
      </RailList>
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
    if (empty) {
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
    }
    if (searchOpen) return searchList();
    return mode === "files" ? files : notebook;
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
                    onClose={closeSearch}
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
                    onClick={openSearch}
                  >
                    <Search size={ICON.MD} />
                  </Button>
                )
              }
        }
      />
      <EdgeScroll
        ref={scrollerRef}
        className={`sidebar-place__scroll workspace-rail__scroll memory-place__scroll ${ROW_REACH}`}
      >
        {/* A list replaced whole (Files ↔ Notebook, search): the old one goes
         * at once and the new one arrives from a blur. */}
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
