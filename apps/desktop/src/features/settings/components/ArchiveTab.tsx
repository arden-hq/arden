import "@/components/layout/plate.css";
import { CHAT_SEARCH_SCOPE, type ChatSearchChat } from "@arden-hq/protocol/sessions";
import { countOf, quoted } from "@arden-hq/std/count";
import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useDeferredValue, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  fetchArchivedSessions,
  permanentlyDeleteArchivedSession,
  permanentlyDeleteArchivedSessions,
  restoreArchivedSession,
  restoreArchivedSessions
} from "@/actions/session-archive";
import {
  permanentlyDeleteArchivedSpace,
  permanentlyDeleteArchivedSpaces,
  restoreArchivedSpace,
  restoreArchivedSpaces
} from "@/actions/spaces/effects";
import { fetchArchivedSpaces } from "@/actions/spaces/records";
import { searchChatsApi } from "@/api/sessions";
import { getStorageSettingsApi } from "@/api/storage";
import { Check } from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRowActions, SettingsRows } from "@/components/layout/SettingsRows";
import { Text } from "@/components/layout/Text";
import { AnchoredPopover } from "@/components/ui/AnchoredPopover";
import { BareButton, Button } from "@/components/ui/Button";
import { Chip } from "@/components/ui/Chip";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { MenuItem } from "@/components/ui/MenuItem";
import { MenuList } from "@/components/ui/MenuList";
import { MoreRow } from "@/components/ui/PanelRows";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SearchInput } from "@/components/ui/SearchInput";
import { SearchMarked } from "@/components/ui/SearchMarked";
import { Select } from "@/components/ui/Select";
import { Toolbar } from "@/components/ui/Toolbar";
import { ValueTrigger } from "@/components/ui/ValueTrigger";
import {
  fetchArchivedWikiPages,
  restoreArchivedMemoryBulk,
  restoreArchivedMemoryPage
} from "@/features/settings/components/archive/archiveActions";
import {
  ARCHIVE_CLEANUP_PRESET,
  ARCHIVE_KIND,
  ARCHIVE_SORT,
  INITIAL_ARCHIVE_FILTER,
  cleanupChatIds,
  filterAndSortChats,
  filterAndSortMemory,
  filterAndSortSpaces,
  rangeIds,
  spaceNameMap,
  spaceOptionsForChats,
  type ArchiveCleanupPreset,
  type ArchiveFilterState,
  type ArchiveKindFilter,
  type ArchivePreviewTarget,
  type ArchiveRowItem,
  type ArchiveSort
} from "@/features/settings/components/archive/archiveModel";
import { ArchivePreview } from "@/features/settings/components/archive/ArchivePreview";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsPageAction,
  SettingsSegmented,
  SettingsSkeletonRows
} from "@/features/settings/components/SettingsPage";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { showNotice } from "@/lib/toast/toast";
import { useStore } from "@/stores";
import {
  archivedSessionsRemote,
  archivedSpacesRemote,
  archivedWikiPagesRemote
} from "@/stores/server-lists";

const PAGE = 25;

type SectionId = "chats" | "spaces" | "memory";

type ArchiveSectionKind = {
  readonly id: SectionId;
  readonly heading: string;
  readonly one: string;
  readonly many: string;
  readonly deleteDescription?: string | undefined;
  readonly restore: {
    readonly one: (id: string) => Promise<void>;
    readonly many: (ids: ReadonlyArray<string>) => Promise<void>;
  };
  readonly remove?: {
    readonly one: (id: string) => Promise<void>;
    readonly many: (ids: ReadonlyArray<string>) => Promise<void>;
  };
};

const CHATS_KIND: ArchiveSectionKind = {
  id: "chats",
  heading: "Chats",
  one: "chat",
  many: "chats",
  deleteDescription:
    "Also removes each chat’s instruction, permission and decision history. This can’t be undone.",
  restore: { one: restoreArchivedSession, many: restoreArchivedSessions },
  remove: { one: permanentlyDeleteArchivedSession, many: permanentlyDeleteArchivedSessions }
};

const SPACES_KIND: ArchiveSectionKind = {
  id: "spaces",
  heading: "Spaces",
  one: "Space",
  many: "Spaces",
  deleteDescription:
    "Removes each Space, its Tasks, and its instructions for good. Its archived chats stay in Archive as standalone chats, and its Memory page is kept.",
  restore: { one: restoreArchivedSpace, many: restoreArchivedSpaces },
  remove: { one: permanentlyDeleteArchivedSpace, many: permanentlyDeleteArchivedSpaces }
};

const MEMORY_KIND: ArchiveSectionKind = {
  id: "memory",
  heading: "Memory",
  one: "Memory page",
  many: "Memory pages",
  restore: { one: restoreArchivedMemoryPage, many: restoreArchivedMemoryBulk }
};

const KIND_OPTIONS: ReadonlyArray<{ readonly value: ArchiveKindFilter; readonly label: string }> = [
  { value: ARCHIVE_KIND.all, label: "All" },
  { value: ARCHIVE_KIND.chats, label: "Chats" },
  { value: ARCHIVE_KIND.spaces, label: "Spaces" },
  { value: ARCHIVE_KIND.memory, label: "Memory" }
];

const SORT_OPTIONS_WITH_MESSAGES: ReadonlyArray<{
  readonly value: ArchiveSort;
  readonly label: string;
}> = [
  { value: ARCHIVE_SORT.newest, label: "Newest" },
  { value: ARCHIVE_SORT.oldest, label: "Oldest" },
  { value: ARCHIVE_SORT.messages, label: "Most messages" }
];

const SORT_OPTIONS_BASIC: ReadonlyArray<{ readonly value: ArchiveSort; readonly label: string }> = [
  { value: ARCHIVE_SORT.newest, label: "Newest" },
  { value: ARCHIVE_SORT.oldest, label: "Oldest" }
];

const readArchive = () =>
  Promise.all([fetchArchivedSessions(), fetchArchivedSpaces(), fetchArchivedWikiPages()]);

function archiveCountLabel(
  loading: boolean,
  hasFilters: boolean,
  kept: number,
  total: number
): string | undefined {
  if (loading) return undefined;
  if (hasFilters) return `${kept} of ${total}`;
  return countOf(total, "item");
}

function selectionKey(section: SectionId, id: string): string {
  return `${section}:${id}`;
}

const filterScope = (f: ArchiveFilterState) =>
  `${f.kind}|${f.onlyEmpty}|${f.onlyOld}|${f.spaceId}|${f.sort}`;

const pickedIds = (
  entries: ReadonlyArray<{ readonly id: string }>,
  section: SectionId,
  selected: ReadonlySet<string>
) => entries.filter((e) => selected.has(selectionKey(section, e.id))).map((e) => e.id);

export function ArchiveTab(): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const openPanel = useStore((s) => s.openPanel);
  const activeSpaces = useStore((s) => s.spaces.recordsById);
  const chats = archivedSessionsRemote.useValue();
  const spaces = archivedSpacesRemote.useValue();
  const memoryPages = archivedWikiPagesRemote.useValue();

  const read = useQuery(
    {
      queryKey: ["archive"],
      queryFn: readArchive,
      enabled: connected
    },
    queryClient
  );
  const storageSettings = useQuery(
    {
      queryKey: ["storage-settings"],
      queryFn: getStorageSettingsApi,
      enabled: connected
    },
    queryClient
  );

  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ArchiveFilterState>(INITIAL_ARCHIVE_FILTER);
  const [preview, setPreview] = useState<ArchivePreviewTarget | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [lastSelected, setLastSelected] = useState<{
    readonly section: SectionId;
    readonly id: string;
  } | null>(null);
  const resetSelectionScope = () => {
    if (selected.size > 0) setSelected(new Set());
    if (lastSelected !== null) setLastSelected(null);
  };
  const changeQuery = (next: string) => {
    if (next.trim() !== query.trim()) resetSelectionScope();
    setQuery(next);
  };
  const changeFilter = (change: (cur: ArchiveFilterState) => ArchiveFilterState) => {
    const next = change(filter);
    if (filterScope(next) !== filterScope(filter)) resetSelectionScope();
    setFilter(next);
  };
  const [cleanupMenuOpen, setCleanupMenuOpen] = useState(false);
  const [pendingCleanup, setPendingCleanup] = useState<ArchiveCleanupPreset | null>(null);
  const cleanupAnchor = useRef<HTMLSpanElement>(null);
  const bulk = useMutationState();
  const deferredQuery = useDeferredValue(query.trim());
  const ftsSearch = useQuery(
    {
      queryKey: ["archive-search", deferredQuery],
      queryFn: ({ signal }) => searchChatsApi(deferredQuery, signal, CHAT_SEARCH_SCOPE.archived),
      enabled: connected && deferredQuery.length >= 2,
      staleTime: 15_000
    },
    queryClient
  );
  const ftsHits = useMemo<ReadonlyMap<string, ChatSearchChat>>(() => {
    if (deferredQuery.length < 2 || ftsSearch.data === undefined) return new Map();
    return new Map(ftsSearch.data.chats.map((hit) => [hit.session_id, hit]));
  }, [deferredQuery, ftsSearch.data]);

  const spaceNames = useMemo(
    () => spaceNameMap(activeSpaces, spaces ?? []),
    [activeSpaces, spaces]
  );

  const spaceFilterOptions = useMemo(
    () => spaceOptionsForChats(chats ?? [], spaceNames),
    [chats, spaceNames]
  );

  const emptyChatIds = useMemo(
    () => cleanupChatIds(chats ?? [], ARCHIVE_CLEANUP_PRESET.empty),
    [chats]
  );
  const oldChatIds = useMemo(
    () => cleanupChatIds(chats ?? [], ARCHIVE_CLEANUP_PRESET.older30d),
    [chats]
  );
  const allChatIds = useMemo(
    () => cleanupChatIds(chats ?? [], ARCHIVE_CLEANUP_PRESET.allChats),
    [chats]
  );

  const keptChats = useMemo(
    () =>
      chats === null
        ? null
        : filterAndSortChats({
            chats,
            query,
            filter,
            spaceNames,
            ftsHits
          }),
    [chats, query, filter, spaceNames, ftsHits]
  );
  const keptSpaces = useMemo(
    () =>
      spaces === null
        ? null
        : filterAndSortSpaces({
            spaces,
            chats: chats ?? [],
            query,
            sort: filter.sort
          }),
    [spaces, chats, query, filter.sort]
  );
  const keptMemory = useMemo(
    () =>
      memoryPages === null
        ? null
        : filterAndSortMemory({
            pages: memoryPages,
            query,
            sort: filter.sort
          }),
    [memoryPages, query, filter.sort]
  );

  if (preview !== null) {
    return (
      <ArchivePreview
        target={preview}
        spaceNames={spaceNames}
        archivedChats={chats ?? []}
        onBack={() => setPreview(null)}
        onOpenTarget={setPreview}
      />
    );
  }

  const showChats = filter.kind === ARCHIVE_KIND.all || filter.kind === ARCHIVE_KIND.chats;
  const showSpaces = filter.kind === ARCHIVE_KIND.all || filter.kind === ARCHIVE_KIND.spaces;
  const showMemory = filter.kind === ARCHIVE_KIND.all || filter.kind === ARCHIVE_KIND.memory;

  const visibleChats = showChats ? (keptChats ?? []) : [];
  const visibleSpaces = showSpaces ? (keptSpaces ?? []) : [];
  const visibleMemory = showMemory ? (keptMemory ?? []) : [];

  const archivedCount = (chats?.length ?? 0) + (spaces?.length ?? 0) + (memoryPages?.length ?? 0);
  const offline = !connected && chats === null && spaces === null && memoryPages === null;
  const loading =
    !offline &&
    loadError === null &&
    (keptChats === null || keptSpaces === null || keptMemory === null);
  const kept = visibleChats.length + visibleSpaces.length + visibleMemory.length;

  const allVisibleKeys = [
    ...visibleChats.map((e) => selectionKey("chats", e.id)),
    ...visibleSpaces.map((e) => selectionKey("spaces", e.id)),
    ...visibleMemory.map((e) => selectionKey("memory", e.id))
  ];
  const pickedChatIds = pickedIds(visibleChats, "chats", selected);
  const pickedSpaceIds = pickedIds(visibleSpaces, "spaces", selected);
  const pickedMemoryIds = pickedIds(visibleMemory, "memory", selected);
  const pickedTotal = pickedChatIds.length + pickedSpaceIds.length + pickedMemoryIds.length;
  const deletablePickedTotal = pickedChatIds.length + pickedSpaceIds.length;

  const toggleItem = (
    section: SectionId,
    orderedIds: ReadonlyArray<string>,
    id: string,
    shiftKey: boolean
  ) => {
    const ids =
      shiftKey && lastSelected?.section === section
        ? rangeIds(orderedIds, lastSelected.id, id)
        : [id];
    setSelected((cur) => {
      const next = new Set(cur);
      const targetKey = selectionKey(section, id);
      const shouldSelect = !cur.has(targetKey);
      for (const entryId of ids) {
        const key = selectionKey(section, entryId);
        if (shouldSelect) next.add(key);
        else next.delete(key);
      }
      return next;
    });
    setLastSelected({ section, id });
  };

  const toggleSectionAll = (section: SectionId, ids: ReadonlyArray<string>) => {
    setSelected((cur) => {
      const next = new Set(cur);
      const allChosen = ids.length > 0 && ids.every((id) => cur.has(selectionKey(section, id)));
      for (const id of ids) {
        const key = selectionKey(section, id);
        if (allChosen) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  };

  const selectAllVisible = () => {
    setSelected(new Set(allVisibleKeys));
  };

  const clearSelection = () => {
    setSelected(new Set());
    setLastSelected(null);
  };

  const runBulkRestore = () =>
    void bulk.run(async () => {
      const spaceIds = [...pickedSpaceIds];
      const chatIds = [...pickedChatIds];
      const memoryIds = [...pickedMemoryIds];
      clearSelection();
      let firstError: unknown = null;
      const runStep = async (step: () => Promise<void>) => {
        try {
          await step();
        } catch (cause) {
          if (firstError === null) firstError = cause;
        }
      };
      if (spaceIds.length > 0) {
        await runStep(() => restoreArchivedSpaces(spaceIds));
        await runStep(() => fetchArchivedSessions());
      }
      const remainingChatIds =
        spaceIds.length > 0
          ? chatIds.filter((id) =>
              (archivedSessionsRemote.get() ?? []).some((session) => session.session_id === id)
            )
          : chatIds;
      if (remainingChatIds.length > 0) {
        await runStep(() => restoreArchivedSessions(remainingChatIds));
      }
      if (memoryIds.length > 0) {
        await runStep(() => restoreArchivedMemoryBulk(memoryIds));
      }
      if (firstError !== null) throw firstError;
      showNotice({
        title: `Restored ${countOf(chatIds.length + spaceIds.length + memoryIds.length, "item")}`
      });
    });

  const runBulkDelete = () =>
    void bulk.run(async () => {
      const spaceIds = [...pickedSpaceIds];
      const chatIds = [...pickedChatIds];
      clearSelection();
      if (spaceIds.length > 0) await permanentlyDeleteArchivedSpaces(spaceIds);
      if (chatIds.length > 0) await permanentlyDeleteArchivedSessions(chatIds);
      showNotice({ title: `Deleted ${countOf(chatIds.length + spaceIds.length, "item")}` });
    });

  const cleanupPresetIds = (preset: ArchiveCleanupPreset): string[] => {
    if (preset === ARCHIVE_CLEANUP_PRESET.empty) return emptyChatIds;
    if (preset === ARCHIVE_CLEANUP_PRESET.older30d) return oldChatIds;
    return allChatIds;
  };

  const cleanupDialogMeta = (
    preset: ArchiveCleanupPreset
  ): { readonly title: string; readonly message: string; readonly confirmLabel: string } => {
    const ids = cleanupPresetIds(preset);
    const chatsText = countOf(ids.length, "chat");
    if (preset === ARCHIVE_CLEANUP_PRESET.empty) {
      return {
        title: `Delete ${chatsText} with no messages?`,
        message: "Removes every archived chat that has zero messages. This can’t be undone.",
        confirmLabel: `Delete ${ids.length}`
      };
    }
    if (preset === ARCHIVE_CLEANUP_PRESET.older30d) {
      return {
        title: `Delete ${chatsText} archived over 30 days ago?`,
        message:
          "Also removes each chat’s instruction, permission and decision history. This can’t be undone.",
        confirmLabel: `Delete ${ids.length}`
      };
    }
    return {
      title: `Empty chats archive (${chatsText})?`,
      message:
        "Permanently deletes every archived chat and its history. Archived Spaces and Memory pages are kept. This can’t be undone.",
      confirmLabel: `Delete ${ids.length}`
    };
  };

  const executePresetCleanup = () => {
    if (pendingCleanup === null) return;
    const ids = cleanupPresetIds(pendingCleanup);
    setPendingCleanup(null);
    if (ids.length === 0) return;
    void bulk.run(async () => {
      clearSelection();
      await permanentlyDeleteArchivedSessions(ids);
      showNotice({ title: `Deleted ${countOf(ids.length, "chat")}` });
    });
  };

  const autoCleanupOn = storageSettings.data?.allow_archived_session_deletion ?? false;
  const hasFiltersActive =
    query.trim().length > 0 ||
    filter.kind !== ARCHIVE_KIND.all ||
    filter.onlyEmpty ||
    filter.onlyOld ||
    filter.spaceId !== "all";
  const countTrailing = archiveCountLabel(loading, hasFiltersActive, kept, archivedCount);

  const activeCleanup = pendingCleanup === null ? null : cleanupDialogMeta(pendingCleanup);

  return (
    <>
      <SettingsPageAction>
        <Stack row nowrap gap="sm">
          <Button
            size="sm"
            variant="quiet"
            onClick={() => openPanel({ panel: "settings", tab: "storage", target: null })}
          >
            <span
              className={clsx(
                "size-1.5 rounded-full inline-block",
                autoCleanupOn ? "bg-ok" : "bg-muted"
              )}
              aria-hidden
            />
            {autoCleanupOn ? "Auto-cleanup: On" : "Auto-cleanup: Off"}
          </Button>
          <span ref={cleanupAnchor} className="inline-flex">
            <ValueTrigger
              label="Clean up archive"
              open={cleanupMenuOpen}
              disabled={loading || bulk.busy || allChatIds.length === 0}
              onOpen={() => setCleanupMenuOpen((open) => !open)}
            >
              Clean up
            </ValueTrigger>
          </span>
        </Stack>
      </SettingsPageAction>

      <AnchoredPopover
        open={cleanupMenuOpen}
        onClose={() => setCleanupMenuOpen(false)}
        anchor={cleanupAnchor}
        align="end"
        variant="menu"
        ariaLabel="Archive cleanup options"
      >
        <MenuList>
          <MenuItem
            gutter={false}
            disabled={emptyChatIds.length === 0}
            trailing={
              <Text as="span" size="detail" tone="muted" tabular>
                {emptyChatIds.length}
              </Text>
            }
            onClick={() => {
              setCleanupMenuOpen(false);
              setPendingCleanup(ARCHIVE_CLEANUP_PRESET.empty);
            }}
          >
            Delete empty chats
          </MenuItem>
          <MenuItem
            gutter={false}
            disabled={oldChatIds.length === 0}
            trailing={
              <Text as="span" size="detail" tone="muted" tabular>
                {oldChatIds.length}
              </Text>
            }
            onClick={() => {
              setCleanupMenuOpen(false);
              setPendingCleanup(ARCHIVE_CLEANUP_PRESET.older30d);
            }}
          >
            Delete older than 30d
          </MenuItem>
          <div className="my-1 border-t border-line" role="separator" />
          <MenuItem
            gutter={false}
            disabled={allChatIds.length === 0}
            className="text-bad"
            trailing={
              <Text as="span" size="detail" tone="muted" tabular>
                {allChatIds.length}
              </Text>
            }
            onClick={() => {
              setCleanupMenuOpen(false);
              setPendingCleanup(ARCHIVE_CLEANUP_PRESET.allChats);
            }}
          >
            Empty chats archive
          </MenuItem>
        </MenuList>
      </AnchoredPopover>

      <ConfirmDialog
        open={activeCleanup !== null}
        title={activeCleanup?.title ?? ""}
        message={activeCleanup?.message}
        cancelLabel="Cancel"
        confirmLabel={activeCleanup?.confirmLabel ?? "Delete"}
        tone="danger"
        busy={bulk.busy}
        onCancel={() => setPendingCleanup(null)}
        onConfirm={executePresetCleanup}
      />

      <Stack gap="sm">
        <Toolbar label="Find archived items">
          <SearchInput
            value={query}
            onChange={changeQuery}
            placeholder="Search titles, messages, Spaces, and Memory"
            trailing={countTrailing}
            fill
          />
        </Toolbar>

        <Toolbar label="Filter and sort archive" wrap gap="sm">
          <SettingsSegmented
            label="Archive item type"
            variant="pill"
            size="sm"
            value={filter.kind}
            options={KIND_OPTIONS}
            onChange={(kind) =>
              changeFilter((cur) => ({
                ...cur,
                kind,
                sort:
                  kind !== ARCHIVE_KIND.all &&
                  kind !== ARCHIVE_KIND.chats &&
                  cur.sort === ARCHIVE_SORT.messages
                    ? ARCHIVE_SORT.newest
                    : cur.sort
              }))
            }
          />
          <div className="ms-auto flex flex-wrap items-center gap-1.5">
            {showChats && (
              <>
                <Chip
                  size="sm"
                  active={filter.onlyEmpty}
                  onClick={() => changeFilter((cur) => ({ ...cur, onlyEmpty: !cur.onlyEmpty }))}
                >
                  {emptyChatIds.length > 0 ? `Empty (${emptyChatIds.length})` : "Empty"}
                </Chip>
                <Chip
                  size="sm"
                  active={filter.onlyOld}
                  onClick={() => changeFilter((cur) => ({ ...cur, onlyOld: !cur.onlyOld }))}
                >
                  30d+
                </Chip>
                {spaceFilterOptions.length > 1 && (
                  <Select
                    aria-label="Filter by Space"
                    size="sm"
                    appearance="sentence-word"
                    value={filter.spaceId}
                    options={spaceFilterOptions}
                    onChange={(spaceId) => changeFilter((cur) => ({ ...cur, spaceId }))}
                  />
                )}
              </>
            )}
            <Select
              aria-label="Sort archive"
              size="sm"
              appearance="sentence-word"
              value={filter.sort}
              options={showChats ? SORT_OPTIONS_WITH_MESSAGES : SORT_OPTIONS_BASIC}
              onChange={(sort) => changeFilter((cur) => ({ ...cur, sort }))}
            />
          </div>
        </Toolbar>
      </Stack>

      {pickedTotal > 0 && (
        <div
          data-plate="tray"
          data-tone="floating"
          className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border border-line rounded-pill"
        >
          <Stack row nowrap gap="sm">
            <span
              className="inline-grid place-items-center size-[var(--select-mark-size)] flex-none rounded-full text-paper bg-ink"
              aria-hidden
            >
              <Check size={ICON.XS} />
            </span>
            <Text as="span" size="label" tone="ink" tabular>
              {`${pickedTotal} of ${allVisibleKeys.length} selected`}
            </Text>
            {pickedTotal < allVisibleKeys.length && (
              <Button size="sm" variant="quiet" disabled={bulk.busy} onClick={selectAllVisible}>
                {`Select all ${allVisibleKeys.length}`}
              </Button>
            )}
            <Button size="sm" variant="quiet" disabled={bulk.busy} onClick={clearSelection}>
              Clear
            </Button>
          </Stack>
          <Stack row nowrap gap="sm">
            <Button size="sm" variant="secondary" disabled={bulk.busy} onClick={runBulkRestore}>
              {`Restore ${pickedTotal}`}
            </Button>
            {deletablePickedTotal > 0 && (
              <ConfirmAction
                busy={bulk.busy}
                triggerVariant="secondary"
                label={`Delete ${countOf(deletablePickedTotal, "item")} for good`}
                confirmLabel="Delete"
                description={
                  pickedMemoryIds.length > 0
                    ? `Permanently deletes ${countOf(deletablePickedTotal, "chat or Space")}. Selected Memory pages stay archived because they are restore-only.`
                    : "Permanently deletes the selected items and their history. Archived chats from deleted Spaces remain in Archive."
                }
                onConfirm={runBulkDelete}
              >
                {`Delete ${deletablePickedTotal}`}
              </ConfirmAction>
            )}
          </Stack>
        </div>
      )}

      {bulk.error && <SettingsError title="Couldn’t finish" message={bulk.error} />}

      {offline && (
        <SettingsError
          title="Couldn’t load your archive"
          message="Arden isn’t answering right now. The archive loads once it’s back."
        />
      )}
      {loadError !== null && (
        <SettingsError
          title="Couldn’t load your archive"
          message={loadError}
          onRetry={() => void read.refetch()}
        />
      )}
      {loading && (
        <Section label="Chats">
          <SettingsSkeletonRows count={4} columns="archive" title={220} sub={140} />
        </Section>
      )}
      {!loading && !offline && loadError === null && archivedCount === 0 && (
        <SettingsEmpty title="Your archive is empty" />
      )}
      {!loading && archivedCount > 0 && kept === 0 && (
        <SettingsEmpty
          title="Nothing matches those filters"
          action={
            hasFiltersActive ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  changeQuery("");
                  changeFilter(() => INITIAL_ARCHIVE_FILTER);
                }}
              >
                Reset filters
              </Button>
            ) : undefined
          }
        />
      )}
      {!loading && kept > 0 && (
        <>
          {showChats && (
            <ArchiveSection
              kind={CHATS_KIND}
              entries={visibleChats}
              total={chats?.length ?? 0}
              filterKey={`${query}|${filter.onlyEmpty}|${filter.onlyOld}|${filter.spaceId}|${filter.sort}`}
              foot={
                deferredQuery.length >= 2 && ftsSearch.data?.has_more
                  ? "Showing top message matches. Refine your search to narrow results."
                  : undefined
              }
              selected={selected}
              disabled={bulk.busy}
              onToggle={(id, shiftKey) =>
                toggleItem(
                  "chats",
                  visibleChats.map((e) => e.id),
                  id,
                  shiftKey
                )
              }
              onToggleAll={() =>
                toggleSectionAll(
                  "chats",
                  visibleChats.map((e) => e.id)
                )
              }
              onPreview={setPreview}
            />
          )}
          {showSpaces && (
            <ArchiveSection
              kind={SPACES_KIND}
              entries={visibleSpaces}
              total={spaces?.length ?? 0}
              filterKey={`${query}|${filter.sort}`}
              selected={selected}
              disabled={bulk.busy}
              onToggle={(id, shiftKey) =>
                toggleItem(
                  "spaces",
                  visibleSpaces.map((e) => e.id),
                  id,
                  shiftKey
                )
              }
              onToggleAll={() =>
                toggleSectionAll(
                  "spaces",
                  visibleSpaces.map((e) => e.id)
                )
              }
              onPreview={setPreview}
            />
          )}
          {showMemory && (
            <ArchiveSection
              kind={MEMORY_KIND}
              entries={visibleMemory}
              total={memoryPages?.length ?? 0}
              filterKey={`${query}|${filter.sort}`}
              selected={selected}
              disabled={bulk.busy}
              onToggle={(id, shiftKey) =>
                toggleItem(
                  "memory",
                  visibleMemory.map((e) => e.id),
                  id,
                  shiftKey
                )
              }
              onToggleAll={() =>
                toggleSectionAll(
                  "memory",
                  visibleMemory.map((e) => e.id)
                )
              }
              onPreview={setPreview}
            />
          )}
        </>
      )}
    </>
  );
}

function ArchiveSection({
  kind,
  entries,
  total,
  filterKey,
  foot,
  selected,
  disabled,
  onToggle,
  onToggleAll,
  onPreview
}: {
  readonly kind: ArchiveSectionKind;
  readonly entries: ReadonlyArray<ArchiveRowItem>;
  readonly total: number;
  readonly filterKey: string;
  readonly foot?: string | undefined;
  readonly selected: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onToggle: (id: string, shiftKey: boolean) => void;
  readonly onToggleAll: () => void;
  readonly onPreview: (target: ArchivePreviewTarget) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const [folded, setFolded] = useState(filterKey);

  if (folded !== filterKey) {
    setFolded(filterKey);
    setShown(PAGE);
  }
  if (entries.length === 0) return null;

  const visible = entries.slice(0, shown);
  const hidden = entries.length - shown;
  const allSelected = entries.every((e) => selected.has(selectionKey(kind.id, e.id)));
  const countLabel = entries.length !== total ? `${entries.length} of ${total}` : `${total}`;

  return (
    <Section
      label={kind.heading}
      meta={countLabel}
      foot={foot}
      anchor={kind.id === "chats" ? "archive-chats" : undefined}
      end={{
        kind: "value",
        node: (
          <Button size="sm" variant="quiet" disabled={disabled} onClick={onToggleAll}>
            {allSelected ? "Deselect all" : "Select all"}
          </Button>
        )
      }}
    >
      <SettingsRows>
        {visible.map((entry) => (
          <ArchivedRow
            key={entry.id}
            entry={entry}
            kind={kind}
            selected={selected.has(selectionKey(kind.id, entry.id))}
            onToggle={(shiftKey) => onToggle(entry.id, shiftKey)}
            onPreview={() => onPreview(entry.preview)}
            disabled={disabled}
          />
        ))}
        {hidden > 0 && (
          <MoreRow hidden={Math.min(PAGE, hidden)} onShow={() => setShown((n) => n + PAGE)} />
        )}
      </SettingsRows>
    </Section>
  );
}

function ArchivedRow({
  entry,
  kind,
  selected,
  onToggle,
  onPreview,
  disabled
}: {
  readonly entry: ArchiveRowItem;
  readonly kind: ArchiveSectionKind;
  readonly selected: boolean;
  readonly onToggle: (shiftKey: boolean) => void;
  readonly onPreview: () => void;
  readonly disabled: boolean;
}) {
  const { busy, error, run } = useMutationState();
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const [confirming, setConfirming] = useState(false);
  const triggers = rowMenuTriggers(setMenu);
  const restore = () => void run(() => kind.restore.one(entry.id));

  const handleToggleClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onToggle(event.shiftKey);
  };

  return (
    <>
      <SettingsDataRow
        columns="archive"
        selected={selected}
        lead={
          <BareButton
            aria-pressed={selected}
            aria-label={selected ? `Deselect ${entry.name}` : `Select ${entry.name}`}
            disabled={disabled}
            className="inline-grid place-items-center size-[var(--select-mark-size)] flex-none rounded-full text-transparent shadow-[inset_0_0_0_var(--select-mark-ring)_var(--control-edge)] transition-[background,box-shadow,color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] active:scale-[var(--press-scale)] focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink),var(--focus-ring)] aria-pressed:text-paper aria-pressed:bg-ink aria-pressed:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink)]"
            onClick={handleToggleClick}
          >
            <Check size={ICON.XS} />
          </BareButton>
        }
        title={
          <BareButton
            onClick={onPreview}
            className="inline-flex items-center gap-1.5 max-w-full min-w-0 text-left hover:underline"
          >
            <span className="truncate">
              {entry.nameRanges !== undefined ? (
                <SearchMarked text={entry.name} ranges={entry.nameRanges} />
              ) : (
                entry.name
              )}
            </span>
          </BareButton>
        }
        tag={
          entry.tag === undefined ? undefined : (
            <span className={entry.tagMono ? "font-mono" : undefined}>{entry.tag}</span>
          )
        }
        sub={
          <BareButton onClick={onPreview} className="block w-full text-left">
            <span className="block">{error ?? entry.line}</span>
            {error === null && entry.messageMatch !== undefined && (
              <span data-plate="well" className="block mt-1.5 text-fixed-metadata text-ink-soft">
                <SearchMarked text={entry.messageMatch.text} ranges={entry.messageMatch.ranges} />
              </span>
            )}
          </BareButton>
        }
        onKeyDown={triggers.onKeyDown}
        onContextMenu={triggers.onContextMenu}
        end={
          <SettingsRowActions>
            <Button size="sm" variant="quiet" disabled={busy || disabled} onClick={restore}>
              Restore
            </Button>
            {kind.remove && (
              <ConfirmAction
                label={`Delete ${quoted(entry.name)} for good`}
                confirmLabel="Delete"
                description={kind.deleteDescription}
                busy={busy || disabled}
                open={confirming}
                onOpenChange={setConfirming}
                onConfirm={() => {
                  const rm = kind.remove;
                  if (rm) void run(() => rm.one(entry.id));
                }}
              >
                Delete
              </ConfirmAction>
            )}
          </SettingsRowActions>
        }
      />
      <ContextMenu
        state={menu}
        onClose={() => setMenu(null)}
        ariaLabel={`${kind.one} actions`}
        entries={[
          { id: "preview", label: "Preview", disabled: busy || disabled, run: onPreview },
          { id: "restore", label: "Restore", disabled: busy || disabled, run: restore },
          ...(kind.remove
            ? [
                { id: "sep", type: "separator" as const },
                {
                  id: "delete",
                  label: "Delete…",
                  tone: "danger" as const,
                  disabled: busy || disabled,
                  run: () => setConfirming(true)
                }
              ]
            : [])
        ]}
      />
    </>
  );
}
