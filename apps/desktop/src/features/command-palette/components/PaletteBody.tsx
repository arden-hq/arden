import { conversationSessionIdOf } from "@/api/spaces";
import { useCallback, useMemo, useRef } from "react";
import { emptyLineClass } from "@/components/ui/emptyLineClass";
import { PaletteCommand as Command } from "@/components/ui/PaletteCommand";
import { PaletteBreadcrumbs } from "@/components/ui/PaletteBreadcrumbs";
import { Row } from "@/features/command-palette/components/Row";
import { filterEntries, groupBySection } from "@/lib/menu/commandEntries/filter";
import { dismissTopBlockingOverlay } from "@/lib/dom/overlayStack";
import { useEntries } from "@/hooks/useEntries";
import { Folder, MessageSquare } from "@/components/icons";
import { navigateToSession } from "@/actions/navigation";
import { askToRenameSpace, performSpaceAction } from "@/actions/spaces/effects";
import {
  spaceActionTarget,
  spaceActionsOffered,
  type SpaceActionContext,
  type SpaceActionTarget,
  type SpaceOfferedAction,
  SPACE_ACTION_AVAILABILITY_STATE,
  SPACE_ACTION_KIND,
  SPACE_PANEL
} from "@/domain/space/spaceActions";
import { formatRelativePast } from "@/lib/format/format";
import { useStore } from "@/stores";
import { spaceListedChats } from "@/domain/chat/sessionPresentation";
import {
  selectSessionSpaceKey,
  selectAtSpaceHome,
  selectSpaceKind,
  selectSpaceWritable
} from "@/stores/session-space";
import type { SessionListItem } from "@/api/types";
import {
  SECTION_LABEL,
  type CommandEntry,
  type Crumb,
  type CommandView
} from "@/lib/menu/commandEntries/types";
import { chatName } from "@/domain/chat/sessionPresentation";
import { useScrollFade } from "@/components/ui/scrollFade";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

const LIST_ID = "command-palette-listbox";
const optionId = (entryId: string) => `${LIST_ID}-opt-${entryId}`;

function spacePaletteRow(
  action: SpaceOfferedAction,
  space: SpaceActionTarget,
  chats: readonly SessionListItem[]
): CommandEntry | null {
  if (action.availability.state === SPACE_ACTION_AVAILABILITY_STATE.disabled) return null;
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
    case SPACE_ACTION_KIND.destination:
    case SPACE_ACTION_KIND.async:
      return {
        ...shared,
        shortcut:
          action.kind === SPACE_ACTION_KIND.async ? action.trailing?.keys.join("") : undefined,
        run: () => performSpaceAction(action, space)
      };
    case SPACE_ACTION_KIND.inlineEdit:
      return { ...shared, run: () => askToRenameSpace(space) };
    case SPACE_ACTION_KIND.panel:
      return action.panel === SPACE_PANEL.chats
        ? { ...shared, children: () => spaceChatsView(space, chats) }
        : null;
  }
}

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

const NO_CRUMBS: Crumb[] = [];

function resolveView(
  rootEntries: CommandEntry[],
  crumbs: readonly Crumb[]
): { view: CommandView; staleCrumbs: boolean } {
  let entries = rootEntries;
  let placeholder = "Search chats or run a command";
  for (const crumb of crumbs) {
    const folder = entries.find((e) => e.id === crumb.id && e.children);
    if (!folder || !folder.children) {
      return {
        view: { placeholder, entries: rootEntries },
        staleCrumbs: true
      };
    }
    const next = folder.children();
    entries = next.entries;
    placeholder = next.placeholder;
  }
  return {
    view: { placeholder, entries },
    staleCrumbs: false
  };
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
    const context: SpaceActionContext = {
      space: spaceActionTarget(source, kind),
      reach: "typed",
      mutable: writable,
      panels: ["chats"],
      atSpaceHome: selectAtSpaceHome(
        { sessions, currentSessionId, pendingSessionId },
        key,
        conversationSessionIdOf(detail)
      )
    };
    return spacePaletteEntry(context, spaceListedChats(sessions, key));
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

  useFocusWhen(true, () => inputRef.current?.focus());

  const changeQuery = useCallback(
    (next: string) => {
      setQuery(next);
      setIndex(0);
    },
    [setIndex, setQuery]
  );

  const pushCrumb = useCallback(
    (entry: CommandEntry) => {
      setCrumbs([...liveCrumbs, { id: entry.id, label: entry.label }]);
      changeQuery("");
    },
    [changeQuery, liveCrumbs, setCrumbs]
  );

  const popCrumb = useCallback(() => {
    setCrumbs(liveCrumbs.slice(0, -1));
    changeQuery("");
  }, [changeQuery, liveCrumbs, setCrumbs]);

  const popTo = useCallback(
    (depth: number) => {
      setCrumbs(liveCrumbs.slice(0, depth));
      changeQuery("");
    },
    [changeQuery, liveCrumbs, setCrumbs]
  );

  function activate(entry: CommandEntry) {
    if (entry.children) {
      pushCrumb(entry);
      return;
    }
    if (entry.run) {
      onClose();
      dismissTopBlockingOverlay();
      void entry.run();
    }
  }

  const safe = filtered.length === 0 ? 0 : Math.min(Math.max(index, 0), filtered.length - 1);
  const selectedValue = filtered[safe]?.id ?? "";

  const grouped = useMemo(() => groupBySection(filtered), [filtered]);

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
          <PaletteBreadcrumbs crumbs={liveCrumbs} onJump={popTo} />
          <Command.Input
            ref={inputRef}
            value={query}
            onValueChange={changeQuery}
            onKeyDown={(e) => {
              if (e.key === KEY.backspace && query.length === 0 && liveCrumbs.length > 0) {
                e.preventDefault();
                popCrumb();
                return;
              }
            }}
            placeholder={view.placeholder}
            spellCheck={false}
            className="command-palette__input"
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
                className="command-palette__group"
              >
                {items.map((entry) => {
                  return (
                    <Row
                      key={entry.id}
                      entry={entry}
                      optionId={optionId(entry.id)}
                      onClick={() => activate(entry)}
                    />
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
