import { SPACE_STATE } from "@arden-hq/protocol/spaces";
import { countOf, quoted } from "@arden-hq/std/count";
import { dayWordsInSentence, formatDayWord } from "@arden-hq/std/time";
import { useMemo, useState } from "react";
import {
  fetchArchivedSessions,
  permanentlyDeleteArchivedSession,
  permanentlyDeleteArchivedSessions,
  restoreArchivedSession,
  restoreArchivedSessions
} from "@/actions/session-archive";
import { restoreArchivedSpace, restoreArchivedSpaces } from "@/actions/spaces/effects";
import { fetchArchivedSpaces } from "@/actions/spaces/records";
import type { ArchivedSession } from "@/api/sessions";
import type { Space } from "@/api/types";
import { Check } from "@/components/icons";
import { Section, Stack } from "@/components/layout/Layout";
import { SettingsRowActions, SettingsRows } from "@/components/layout/SettingsRows";
import { Badge } from "@/components/ui/Badge";
import { BareButton, Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import { MoreRow } from "@/components/ui/PanelRows";
import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SearchInput } from "@/components/ui/SearchInput";
import { Toolbar } from "@/components/ui/Toolbar";
import { archivedChatName } from "@/domain/chat/sessionPresentation";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeletonRows
} from "@/features/settings/components/SettingsPage";
import { useQuery } from "@tanstack/react-query";
import { useMutationState } from "@/hooks/useMutationState";
import { queryClient } from "@/lib/data/queryClient";
import { userErrorText } from "@/lib/format/userErrorText";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import { archivedSessionsRemote, archivedSpacesRemote } from "@/stores/server-lists";

const PAGE = 25;
type ArchiveEntry = { id: string; name: string; line: string };
type ArchiveKind = {
  heading: string;
  one: string;
  many: string;
  restore: {
    one: (id: string) => Promise<void>;
    many: (ids: ReadonlyArray<string>) => Promise<void>;
  };
  remove?: {
    one: (id: string) => Promise<void>;
    many: (ids: ReadonlyArray<string>) => Promise<void>;
  };
};

const CHATS: ArchiveKind = {
  heading: "Chats",
  one: "chat",
  many: "chats",
  restore: { one: restoreArchivedSession, many: restoreArchivedSessions },
  remove: { one: permanentlyDeleteArchivedSession, many: permanentlyDeleteArchivedSessions }
};
const SPACES: ArchiveKind = {
  heading: "Spaces",
  one: "Space",
  many: "Spaces",
  restore: { one: restoreArchivedSpace, many: restoreArchivedSpaces }
};

function archivedWhen(iso: string | null, now = Date.now()): string {
  if (iso === null) return "";
  const at = new Date(iso).getTime();
  return Number.isNaN(at) ? "" : dayWordsInSentence(formatDayWord(Math.min(at, now), now));
}

const chatEntry = (s: ArchivedSession): ArchiveEntry => ({
  id: s.session_id,
  name: archivedChatName(s),
  line: [
    s.archived_at && `Archived ${archivedWhen(s.archived_at)}`,
    countOf(s.message_count, "message")
  ]
    .filter(Boolean)
    .join(", ")
});

const spaceEntry = (s: Space): ArchiveEntry => ({
  id: s.space_id,
  name: s.name,
  line:
    s.state.kind === SPACE_STATE.archived
      ? `Space, archived ${archivedWhen(s.state.archived_at)}`
      : "Space"
});

const matching = (entries: ArchiveEntry[] | null, query: string): ArchiveEntry[] | null => {
  if (entries === null) return null;
  const q = query.trim().toLowerCase();
  return q ? entries.filter((e) => e.name.toLowerCase().includes(q)) : entries;
};
const readArchive = () => Promise.all([fetchArchivedSessions(), fetchArchivedSpaces()]);

export function ArchiveTab(): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const chats = archivedSessionsRemote.useValue();
  const spaces = archivedSpacesRemote.useValue();
  const read = useQuery(
    {
      queryKey: ["archive"],
      queryFn: readArchive,
      enabled: connected
    },
    queryClient
  );
  const loadError = read.isFetching || read.error === null ? null : userErrorText(read.error);
  const [query, setQuery] = useState("");

  const chatEntries = useMemo(() => chats?.map(chatEntry) ?? null, [chats]);
  const spaceEntries = useMemo(() => spaces?.map(spaceEntry) ?? null, [spaces]);
  const keptChats = useMemo(() => matching(chatEntries, query), [chatEntries, query]);
  const keptSpaces = useMemo(() => matching(spaceEntries, query), [spaceEntries, query]);

  const archivedCount = (chats?.length ?? 0) + (spaces?.length ?? 0);
  const offline = !connected && chats === null && spaces === null;
  const loading = !offline && loadError === null && (chatEntries === null || spaceEntries === null);
  const kept = (keptChats?.length ?? 0) + (keptSpaces?.length ?? 0);

  return (
    <>
      <Toolbar label="Find archived items">
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search your archive"
          trailing={loading ? undefined : countOf(archivedCount, "item")}
          fill
        />
      </Toolbar>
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
        <SettingsEmpty title="Nothing matches that search" />
      )}
      {!loading && kept > 0 && (
        <>
          <ArchiveSection
            kind={CHATS}
            entries={keptChats ?? []}
            total={chats?.length ?? 0}
            query={query}
          />
          <ArchiveSection
            kind={SPACES}
            entries={keptSpaces ?? []}
            total={spaces?.length ?? 0}
            query={query}
          />
        </>
      )}
    </>
  );
}

function ArchiveSection({
  kind,
  entries,
  total,
  query
}: {
  kind: ArchiveKind;
  entries: ArchiveEntry[];
  total: number;
  query: string;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [shown, setShown] = useState(PAGE);
  const [folded, setFolded] = useState(query);
  const bulk = useMutationState();

  if (folded !== query) {
    setFolded(query);
    setShown(PAGE);
  }
  if (entries.length === 0) return null;

  const visible = entries.slice(0, shown);
  const hidden = entries.length - shown;
  const picked = entries.filter((e) => selected.has(e.id)).map((e) => e.id);
  const toggle = (id: string) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const inBulk = (call: (ids: ReadonlyArray<string>) => Promise<void>) => () =>
    void bulk.run(async () => {
      setSelected(new Set());
      await call(picked);
    });
  const countLabel = query.trim() ? `${entries.length} of ${total}` : `${total}`;

  return (
    <Section
      label={kind.heading}
      meta={picked.length > 0 ? undefined : countLabel}
      end={
        picked.length > 0
          ? {
              kind: "value",
              node: (
                <Stack row gap="section">
                  <Badge variant="ghost">{picked.length} selected</Badge>
                  <Button
                    size="sm"
                    variant="quiet"
                    disabled={bulk.busy}
                    onClick={inBulk(kind.restore.many)}
                  >
                    {`Restore ${picked.length}`}
                  </Button>
                  {kind.remove && (
                    <ConfirmAction
                      busy={bulk.busy}
                      label={`Delete ${countOf(picked.length, kind.one, kind.many)} for good`}
                      confirmLabel="Delete"
                      description="Also removes each chat’s instruction, permission and decision history. This can’t be undone."
                      onConfirm={inBulk(kind.remove.many)}
                    >
                      {`Delete ${picked.length}`}
                    </ConfirmAction>
                  )}
                </Stack>
              )
            }
          : undefined
      }
    >
      <Stack gap="md">
        {bulk.error && <SettingsError title="Couldn’t finish" message={bulk.error} />}
        <SettingsRows>
          {visible.map((entry) => (
            <ArchivedRow
              key={entry.id}
              entry={entry}
              kind={kind}
              selected={selected.has(entry.id)}
              onToggle={() => toggle(entry.id)}
              disabled={bulk.busy}
            />
          ))}
          {hidden > 0 && (
            <MoreRow hidden={Math.min(PAGE, hidden)} onShow={() => setShown((n) => n + PAGE)} />
          )}
        </SettingsRows>
      </Stack>
    </Section>
  );
}

function ArchivedRow({
  entry,
  kind,
  selected,
  onToggle,
  disabled
}: {
  entry: ArchiveEntry;
  kind: ArchiveKind;
  selected: boolean;
  onToggle: () => void;
  disabled: boolean;
}) {
  const { busy, error, run } = useMutationState();
  const [menu, setMenu] = useState<ContextMenuPosition | null>(null);
  const [confirming, setConfirming] = useState(false);
  const triggers = rowMenuTriggers(setMenu);
  const restore = () => void run(() => kind.restore.one(entry.id));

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
            onClick={onToggle}
          >
            <Check size={ICON.XS} />
          </BareButton>
        }
        title={entry.name}
        sub={error ?? entry.line}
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
                description="Also removes this chat’s instruction, permission and decision history. This can’t be undone."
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
