import { rowMenuTriggers } from "@/components/ui/rowMenu";
import { SettingsRows, SettingsRowActions } from "@/components/layout/SettingsRows";
import { useMemo, useState } from "react";
import { MoreRow } from "@/components/ui/PanelRows";
import { Toolbar } from "@/components/ui/Toolbar";
import { archivedSpacesRemote, archivedSessionsRemote } from "@/stores/server-lists";
import { Check } from "@/components/icons";
import { useStore } from "@/stores";
import { fetchArchivedSpaces } from "@/actions/spaces/records";
import {
  fetchArchivedSessions,
  permanentlyDeleteArchivedSession,
  permanentlyDeleteArchivedSessions,
  restoreArchivedSession,
  restoreArchivedSessions
} from "@/actions/session-archive";
import { restoreArchivedSpace, restoreArchivedSpaces } from "@/actions/spaces/effects";
import type { ArchivedSession } from "@/api/sessions";
import type { Space } from "@/api/types";
import { SPACE_STATE } from "@arden-hq/protocol/spaces";
import { useCachedRead } from "@/hooks/useCachedRead";
import { useMutationState } from "@/hooks/useMutationState";
import { ICON } from "@/lib/theme/icons";
import { SearchInput } from "@/components/ui/SearchInput";
import { BareButton, Button } from "@/components/ui/Button";
import { ConfirmAction } from "@/components/ui/ConfirmAction";
import { ContextMenu, type ContextMenuPosition } from "@/components/ui/ContextMenu";
import {
  SettingsDataRow,
  SettingsEmpty,
  SettingsError,
  SettingsSkeleton
} from "@/features/settings/components/SettingsPage";
import { settingsErrorMessage } from "@/features/settings/lib/settingsLoadState";
import { archivedChatName } from "@/domain/chat/sessionPresentation";
import { userErrorText } from "@/lib/format/userErrorText";
import { Badge } from "@/components/ui/Badge";
import { countOf, quoted } from "@arden-hq/std/count";
import { dayWordsInSentence, formatDayWord } from "@arden-hq/std/time";
import { Stack, Section } from "@/components/layout/Layout";

const PAGE = 25;

type ArchiveEntry = {
  readonly id: string;
  readonly name: string;
  readonly line: string;
};

function archivedWhen(iso: string | null, now = Date.now()): string {
  if (iso === null) return "";
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return "";
  return dayWordsInSentence(formatDayWord(Math.min(at, now), now));
}

const chatEntry = (session: ArchivedSession): ArchiveEntry => ({
  id: session.session_id,
  name: archivedChatName(session),
  line: [
    session.archived_at && `Archived ${archivedWhen(session.archived_at)}`,
    countOf(session.message_count, "message")
  ]
    .filter(Boolean)
    .join(", ")
});

const spaceEntry = (space: Space): ArchiveEntry => ({
  id: space.space_id,
  name: space.name,
  line:
    space.state.kind === SPACE_STATE.archived
      ? `Space, archived ${archivedWhen(space.state.archived_at)}`
      : "Space"
});

type ArchiveKind = {
  readonly heading: string;
  readonly one: string;
  readonly many: string;
  readonly restore: {
    one: (id: string) => Promise<void>;
    many: (ids: ReadonlyArray<string>) => Promise<void>;
  };
  readonly remove?: {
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

const matching = (entries: ArchiveEntry[] | null, query: string): ArchiveEntry[] | null => {
  if (entries === null) return null;
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries.filter((entry) => entry.name.toLowerCase().includes(q));
};

const readArchive = () => Promise.all([fetchArchivedSessions(), fetchArchivedSpaces()]);

export function ArchiveTab(): React.JSX.Element {
  const connected = useStore((s) => s.connected);
  const chats = archivedSessionsRemote.useValue();
  const spaces = archivedSpacesRemote.useValue();
  const read = useCachedRead(connected ? "archive" : null, readArchive);
  const loadError = read.loading || read.error === null ? null : userErrorText(read.error);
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
          message={settingsErrorMessage(loadError)}
          onRetry={() => void read.refresh()}
        />
      )}
      {loading && (
        <Section label="Chats">
          <SettingsRows>
            {[0, 1, 2, 3].map((index) => (
              <SettingsDataRow
                key={index}
                columns="archive"
                title={<SettingsSkeleton width={220} />}
                sub={<SettingsSkeleton width={140} />}
              />
            ))}
          </SettingsRows>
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
  const picked = entries.filter((entry) => selected.has(entry.id)).map((entry) => entry.id);

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const remove = kind.remove;
  const inBulk = (call: (ids: ReadonlyArray<string>) => Promise<void>) => () =>
    void bulk.run(async () => {
      const ids = picked;
      setSelected(new Set());
      await call(ids);
    });

  const count = query.trim() ? `${entries.length} of ${total}` : `${total}`;

  return (
    <Section
      label={kind.heading}
      meta={picked.length > 0 ? undefined : count}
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
                  {remove && (
                    <ConfirmAction
                      busy={bulk.busy}
                      label={`Delete ${countOf(picked.length, kind.one, kind.many)} for good`}
                      confirmLabel="Delete"
                      description="Also removes each chat’s instruction, permission and decision history. This can’t be undone."
                      onConfirm={inBulk(remove.many)}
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
            <MoreRow
              hidden={Math.min(PAGE, hidden)}
              onShow={() => setShown((shownCount) => shownCount + PAGE)}
            />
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
  const menuTriggers = rowMenuTriggers(setMenu);
  const { name } = entry;
  const remove = kind.remove;
  const restore = () => void run(() => kind.restore.one(entry.id));
  return (
    <>
      <SettingsDataRow
        columns="archive"
        selected={selected}
        lead={
          <BareButton
            aria-pressed={selected}
            aria-label={selected ? `Deselect ${name}` : `Select ${name}`}
            disabled={disabled}
            className="inline-grid place-items-center size-[var(--select-mark-size)] flex-none rounded-full text-transparent shadow-[inset_0_0_0_var(--select-mark-ring)_var(--control-edge)] transition-[background,box-shadow,color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] active:scale-[var(--press-scale)] focus-visible:outline-none focus-visible:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink),var(--focus-ring)] aria-pressed:text-paper aria-pressed:bg-ink aria-pressed:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink)]"
            onClick={onToggle}
          >
            <Check size={ICON.XS} />
          </BareButton>
        }
        title={name}
        sub={error ?? entry.line}
        onKeyDown={menuTriggers.onKeyDown}
        onContextMenu={menuTriggers.onContextMenu}
        end={
          <SettingsRowActions>
            <Button size="sm" variant="quiet" disabled={busy || disabled} onClick={restore}>
              Restore
            </Button>
            {remove && (
              <ConfirmAction
                label={`Delete ${quoted(name)} for good`}
                confirmLabel="Delete"
                description="Also removes this chat’s instruction, permission and decision history. This can’t be undone."
                busy={busy || disabled}
                open={confirming}
                onOpenChange={setConfirming}
                onConfirm={() => void run(() => remove.one(entry.id))}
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
          ...(remove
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
