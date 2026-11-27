import { useCallback, useMemo, useRef } from "react";
import { navigateToSession } from "@/actions/navigation";
import { askToRenameSpace, performSpaceAction } from "@/actions/spaces/effects";
import { conversationSessionIdOf } from "@/api/spaces";
import type { SessionListItem } from "@/api/types";
import { SpaceName, SpaceStateMark } from "@/components/domain/space-mark/SpaceName";
import { ChevronRight, Folder, MessageSquare } from "@/components/icons";
import { emptyLineClass } from "@/components/ui/emptyLineClass";
import { ListRow } from "@/components/ui/ListRow";
import { PaletteBreadcrumbs } from "@/components/ui/PaletteBreadcrumbs";
import { PaletteCommand as Command } from "@/components/ui/PaletteCommand";
import { useScrollFade } from "@/components/ui/scrollFade";
import { chatName, spaceListedChats } from "@/domain/chat/sessionPresentation";
import {
  spaceActionTarget,
  spaceActionsOffered,
  type SpaceActionContext,
  type SpaceActionTarget,
  type SpaceOfferedAction
} from "@/domain/space/spaceActions";
import { useEntries } from "@/hooks/useEntries";
import { dismissTopBlockingOverlay } from "@/lib/dom/overlayStack";
import { formatRelativePast } from "@/lib/format/format";
import { filterEntries, groupBySection } from "@/lib/menu/commandEntries/filter";
import {
  SECTION_LABEL,
  type CommandEntry,
  type CommandView,
  type Crumb
} from "@/lib/menu/commandEntries/types";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { ICON } from "@/lib/theme/icons";
import { useStore } from "@/stores";
import {
  selectAtSpaceHome,
  selectSessionSpaceKey,
  selectSpaceKind,
  selectSpaceWritable
} from "@/stores/session-space";

const LIST_ID = "command-palette-listbox";
const NO_CRUMBS: Crumb[] = [];

function spaceChatsView(space: SpaceActionTarget, chats: readonly SessionListItem[]): CommandView {
  return {
    placeholder: `Search ${space.title} chats`,
    entries: chats.map((chat) => {
      const label = chatName(chat);
      return {
        id: `space-chat:${chat.session_id}`,
        section: "suggested" as const,
        label,
        hint: formatRelativePast(chat.last_activity),
        icon: MessageSquare,
        run: () => navigateToSession(chat.session_id),
        search: `${label.toLowerCase()} chat ${space.title.toLowerCase()}`
      };
    })
  };
}

function spacePaletteRow(
  action: SpaceOfferedAction,
  space: SpaceActionTarget,
  chats: readonly SessionListItem[]
): CommandEntry | null {
  if (action.availability.state === "disabled") return null;
  const shared = {
    id: `space-action:${action.id}`,
    section: "suggested" as const,
    label: action.label,
    hint: space.title,
    space: space.key,
    icon: action.icon,
    search: `${action.keywords.join(" ")} ${space.title.toLowerCase()}`
  };
  switch (action.kind) {
    case "destination":
    case "async":
      return {
        ...shared,
        shortcut: action.kind === "async" ? action.trailing?.keys.join("") : undefined,
        run: () => performSpaceAction(action, space)
      };
    case "inline-edit":
      return { ...shared, run: () => askToRenameSpace(space) };
    case "panel":
      return action.panel === "chats"
        ? { ...shared, children: () => spaceChatsView(space, chats) }
        : null;
  }
}

function spacePaletteEntry(
  context: SpaceActionContext,
  chats: readonly SessionListItem[]
): CommandEntry {
  const { space } = context;
  const rows = spaceActionsOffered(context).flatMap((action) => {
    const row = spacePaletteRow(action, space, chats);
    return row ? [row] : [];
  });
  return {
    id: `space-actions:${space.key}`,
    section: "suggested",
    label: "Space actions",
    hint: space.title,
    space: space.key,
    icon: Folder,
    children: () => ({ placeholder: `Search ${space.title} actions`, entries: rows }),
    search: `space actions ${space.title.toLowerCase()} ${rows.map((row) => row.search).join(" ")}`
  };
}

function resolveView(
  rootEntries: CommandEntry[],
  crumbs: readonly Crumb[]
): { view: CommandView; staleCrumbs: boolean } {
  let entries = rootEntries;
  let placeholder = "Search chats or run a command";
  for (const crumb of crumbs) {
    const folder = entries.find((e) => e.id === crumb.id && e.children);
    if (!folder?.children)
      return { view: { placeholder, entries: rootEntries }, staleCrumbs: true };
    const next = folder.children();
    entries = next.entries;
    placeholder = next.placeholder;
  }
  return { view: { placeholder, entries }, staleCrumbs: false };
}

function useSpacePaletteEntry(): CommandEntry | null {
  const openSpaceKey = useStore((s) => s.spaces.openSpaceKey);
  const currentSessionId = useStore((s) => s.currentSessionId);
  const pendingSessionId = useStore((s) => s.pendingSessionId);
  const sessionSpaceKey = useStore((s) => selectSessionSpaceKey(s, s.currentSessionId));
  const detailByKey = useStore((s) => s.spaces.detailByKey);
  const overview = useStore((s) => s.spaces.overview);
  const sessions = useStore((s) => s.sessions);
  const key = sessionSpaceKey ?? openSpaceKey;
  const writable = useStore((s) => !key || selectSpaceWritable(s, key));
  const kind = useStore((s) => (key ? selectSpaceKind(s, key) : "ordinary"));
  return useMemo(() => {
    if (!key) return null;
    const detail = detailByKey[key];
    const source = detail ?? overview?.spaces.find((row) => row.key === key);
    if (!source) return null;
    return spacePaletteEntry(
      {
        space: spaceActionTarget(source, kind),
        reach: "typed",
        mutable: writable,
        panels: ["chats"],
        atSpaceHome: selectAtSpaceHome(
          { sessions, currentSessionId, pendingSessionId },
          key,
          conversationSessionIdOf(detail)
        )
      },
      spaceListedChats(sessions, key)
    );
  }, [key, kind, currentSessionId, pendingSessionId, detailByKey, writable, overview, sessions]);
}

export function PaletteBody({
  query,
  setQuery,
  index,
  setIndex,
  crumbs,
  setCrumbs,
  onClose
}: {
  query: string;
  setQuery: (q: string) => void;
  index: number;
  setIndex: React.Dispatch<React.SetStateAction<number>>;
  crumbs: Crumb[];
  setCrumbs: React.Dispatch<React.SetStateAction<Crumb[]>>;
  onClose: () => void;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  useScrollFade(listRef, true);
  const appEntries = useEntries();
  const spaceEntry = useSpacePaletteEntry();
  const rootEntries = useMemo(
    () => (spaceEntry ? [spaceEntry, ...appEntries] : appEntries),
    [spaceEntry, appEntries]
  );
  const { view, staleCrumbs } = useMemo(
    () => resolveView(rootEntries, crumbs),
    [rootEntries, crumbs]
  );
  const liveCrumbs = staleCrumbs ? NO_CRUMBS : crumbs;
  const filtered = useMemo(() => filterEntries(view.entries, query), [view.entries, query]);
  const grouped = useMemo(() => groupBySection(filtered), [filtered]);
  useFocusWhen(true, () => inputRef.current?.focus());

  const changeQuery = useCallback(
    (next: string) => {
      setQuery(next);
      setIndex(0);
    },
    [setIndex, setQuery]
  );

  const activate = (entry: CommandEntry) => {
    if (entry.children) {
      setCrumbs([...liveCrumbs, { id: entry.id, label: entry.label }]);
      changeQuery("");
      return;
    }
    if (entry.run) {
      onClose();
      dismissTopBlockingOverlay();
      void entry.run();
    }
  };

  const safe = filtered.length === 0 ? 0 : Math.min(Math.max(index, 0), filtered.length - 1);
  const selectedValue = filtered[safe]?.id ?? "";

  return (
    <Command
      value={selectedValue}
      onValueChange={(value) => {
        const nextIndex = filtered.findIndex((entry) => entry.id === value);
        if (nextIndex >= 0) setIndex(nextIndex);
      }}
      shouldFilter={false}
      loop
      className="contents"
      label="Command palette"
    >
      <div className="picker-layout__search">
        <div className="picker-layout__search-line">
          <PaletteBreadcrumbs
            crumbs={liveCrumbs}
            onJump={(depth) => {
              setCrumbs(liveCrumbs.slice(0, depth));
              changeQuery("");
            }}
          />
          <Command.Input
            ref={inputRef}
            value={query}
            onValueChange={changeQuery}
            onKeyDown={(e) => {
              if (e.key === "Backspace" && query.length === 0 && liveCrumbs.length > 0) {
                e.preventDefault();
                setCrumbs(liveCrumbs.slice(0, -1));
                changeQuery("");
              }
            }}
            placeholder={view.placeholder}
            spellCheck={false}
            className="min-w-0 flex-1 h-full p-0 border-0 outline-none text-ink bg-transparent [font:var(--weight-heading)_var(--text-lede)/1.2_var(--sans)] focus-visible:outline-none placeholder:text-placeholder"
          />
        </div>
      </div>

      <Command.List ref={listRef} id={LIST_ID} className="picker-layout__results scroll-thin">
        <div>
          {filtered.length === 0 ? (
            <Command.Empty className={emptyLineClass(true)}>Nothing matches.</Command.Empty>
          ) : (
            grouped.map(({ section, items }) => (
              <Command.Group
                key={section}
                heading={<span className="picker-layout__heading">{SECTION_LABEL[section]}</span>}
                className="[&_[cmdk-group-items]]:grid [&_[cmdk-group-items]]:gap-[var(--list-gap)]"
              >
                {items.map((entry) => {
                  const Icon = entry.icon;
                  return (
                    <Command.Item
                      key={entry.id}
                      asChild
                      value={entry.id}
                      keywords={entry.search.split(" ")}
                      id={`${LIST_ID}-opt-${entry.id}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onSelect={() => activate(entry)}
                    >
                      <ListRow
                        look="palette"
                        lead={
                          entry.space !== undefined && !entry.hint ? (
                            <SpaceStateMark spaceKey={entry.space} size={ICON.MD} />
                          ) : (
                            <Icon size={ICON.MD} />
                          )
                        }
                        label={entry.label}
                        shortcut={entry.shortcut}
                        end={
                          entry.hint || entry.children
                            ? {
                                kind: entry.children ? "chevron" : "value",
                                node: (
                                  <>
                                    {entry.hint && (
                                      <span className="min-w-0 flex-none text-muted [font:var(--type-meta-strong)] truncate">
                                        {entry.space === undefined ? (
                                          entry.hint
                                        ) : (
                                          <SpaceName spaceKey={entry.space}>{entry.hint}</SpaceName>
                                        )}
                                      </span>
                                    )}
                                    {entry.children && (
                                      <ChevronRight
                                        size={ICON.XS}
                                        className="flex-none text-muted"
                                        aria-hidden
                                      />
                                    )}
                                  </>
                                )
                              }
                            : undefined
                        }
                      />
                    </Command.Item>
                  );
                })}
              </Command.Group>
            ))
          )}
        </div>
      </Command.List>
    </Command>
  );
}
