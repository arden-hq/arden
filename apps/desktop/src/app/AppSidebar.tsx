import { RailPlaceHead } from "@/components/layout/RailPlace";
import { fetchInbox } from "@/actions/inbox-view";
import { automationsRemote } from "@/stores/server-lists";
import {
  navigateHome,
  navigateToSpace,
  navigateToPanel,
  navigateToSession
} from "@/actions/navigation";
import { BookOpen01, MessageSquare, TimeSchedule } from "@/components/icons";
import { AppMenu } from "@/components/workspace/AppMenu";
import { SidebarCard, type SidebarCardItem } from "@/components/workspace/SidebarCard";
import { SidebarPlaceSlot } from "@/components/workspace/SidebarPlaceSlot";
import { tabCount } from "@/components/workspace/tabCount";
import { WorkspaceRail, WorkspaceRailFooter } from "@/components/workspace/WorkspaceRail";
import { SpaceMark } from "@/components/domain/space-mark/SpaceMark";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import { useVisibilityPoll } from "@/hooks/useVisibilityPoll";
import { WORKSPACE_ROUTES } from "@/lib/navigation/workspaceRoutes";
import { ICON } from "@/lib/theme/icons";
import { getState, useStore } from "@/stores";
import { selectViewedSessionId, selectWorkingChatIds, sessionById } from "@/stores/session-sets";
import { useTaskStore } from "@/stores/tasks";
import { approvalsOf } from "@/features/inbox";
import { AutomationFailures } from "./AutomationFailures";
import { ActivePlace } from "@/app/ActivePlace";
import { needingALook } from "@/features/automations";
import { useMemo, type ReactNode } from "react";
import { SpacesPlace, useSpaces, type SpaceItem } from "@/features/sessions";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { ROW_REACH } from "@/components/ui/ListRow";

const INBOX_POLL_MS = 30_000;

export function AppSidebar({
  collapsed,
  settled
}: {
  readonly collapsed: boolean;
  readonly settled: boolean;
}) {
  const panel = useStore((s) => s.workspace?.panel ?? null);
  const place = placeOf(panel);
  useVisibilityPoll(() => void fetchInbox(), INBOX_POLL_MS);
  return (
    <WorkspaceRail label="Sidebar">
      {!(collapsed && settled) &&
        (place === "automations" || place === "memory" ? (
          <PageListSlot place={place} />
        ) : (
          <SpacesPlace />
        ))}
      <WorkspaceRailFooter label="Arden">
        <AppMenu />
      </WorkspaceRailFooter>
    </WorkspaceRail>
  );
}

function PlaceBody({ place }: { readonly place: SidebarPlace }) {
  switch (place) {
    case "spaces":
      return <SpacesPlace />;
    case "automations":
    case "memory":
      return <PageListSlot place={place} />;
  }
}

function useAutomationsNeedingALook(): number {
  const automations = automationsRemote.useValue();
  return useMemo(() => needingALook(automations ?? []).length, [automations]);
}

const PAGE_PLACE = {
  automations: { label: "Automations", icon: TimeSchedule },
  memory: { label: "Memory", icon: BookOpen01 }
} as const;

function PageListSlot({ place }: { readonly place: "automations" | "memory" }) {
  const open = useStore((s) => s.workspace?.panel === place);
  const { label, icon: PlaceIcon } = PAGE_PLACE[place];
  if (open) return <SidebarPlaceSlot label={label} />;
  return (
    <>
      <RailPlaceHead
        content={{
          kind: "heading",
          title: label,
          mark: <PlaceIcon size={ICON.MD} />,
          onClick: () => void navigateToPanel(place)
        }}
      />
      {place === "automations" && (
        <>
          <EdgeScroll className={`sidebar-place__scroll workspace-rail__scroll ${ROW_REACH}`}>
            <AutomationFailures />
          </EdgeScroll>
        </>
      )}
    </>
  );
}

function preparePlace(next: SidebarPlace): void {
  if (next !== "spaces") void WORKSPACE_ROUTES[next].route.prepare().catch(() => undefined);
}

function choosePlace(next: SidebarPlace, place: SidebarPlace): void {
  if (next !== "spaces") {
    void navigateToPanel(next);
    return;
  }
  if (place !== "spaces") void returnToSpaces();
}

type CardKey = "chats" | "automations" | "memory";
const CARD_PLACE = {
  chats: "spaces",
  automations: "automations",
  memory: "memory"
} as const satisfies Record<CardKey, SidebarPlace>;
const isCardKey = (key: string): key is CardKey => key in CARD_PLACE;

export function AppSidebarCard({
  collapsed,
  settled
}: {
  readonly collapsed: boolean;
  readonly settled: boolean;
}) {
  const panel = useStore((s) => s.workspace?.panel ?? null);
  const place = placeOf(panel);
  const dock = useStore((s) => s.prefs.sidebarDock);
  const setPref = useStore((s) => s.setPref);
  const failed = useAutomationsNeedingALook();
  const spaces = useSpaces();
  const active = useActiveSignal();
  const opened = useStore((s) => {
    const current =
      s.workspace && "current" in s.workspace ? JSON.stringify(s.workspace.current) : "";
    return `${selectViewedSessionId(s) ?? ""}|${current}`;
  });
  const taskPeek = useTaskStore((state) => state.peekId);
  const keepKey = useStore((s) => `${s.spaces.openSpaceKey ?? ""}|${s.workspace?.panel ?? ""}`);
  const landed = useStore((s) => {
    const open = s.spaces.openSpaceKey;
    if (open === null) return true;
    const id = selectViewedSessionId(s);
    return sessionById(s.sessions, id)?.space_id === open;
  });
  const item = (
    key: CardKey,
    label: string,
    icon: ReactNode,
    extra: Partial<SidebarCardItem> = {}
  ): SidebarCardItem => ({
    key,
    label,
    icon,
    current: key !== "chats" && CARD_PLACE[key] === place,
    onChoose: () => choosePlace(CARD_PLACE[key], place),
    onIntent: () => preparePlace(CARD_PLACE[key]),
    ...extra
  });
  const groups: SidebarCardItem[][] = [
    [
      ...cardSpaces(spaces).map(({ space, ask, state, active: open, unread }): SidebarCardItem => ({
        key: `${SPACE_KEY}${space.key}`,
        label: [space.title, ask, unread ? "unread" : undefined].filter(Boolean).join(", "),
        icon: (
          <span className="sidebar-card__mark">
            <SpaceMark spaceKey={space.key} state={state} size={ICON.MD} />
          </span>
        ),
        current: open,
        dot: spaceCardDot(state, unread),
        flyout: SPACES_FLYOUT,
        onChoose: () => void navigateToSpace(space.key),
        tour: `space:${space.key}`
      })),
      item(
        "chats",
        active.label,
        <span className="sidebar-card__mark" data-state={active.working ? "working" : undefined}>
          <MessageSquare size={ICON.MD} />
        </span>,
        { dot: active.approvals > 0 ? "warn" : undefined, tour: "spaces" }
      )
    ],
    [
      item(
        "automations",
        failed > 0 ? `Automations, ${failed} need a look` : "Automations",
        <TimeSchedule size={ICON.MD} />,
        { badge: failed > 0 ? tabCount(failed) : undefined, tour: "automations" }
      ),
      item("memory", "Memory", <BookOpen01 size={ICON.MD} />, { tour: "memory" })
    ]
  ];
  return (
    <SidebarCard
      collapsed={collapsed}
      settled={settled}
      dock={dock}
      groups={groups}
      foot={<AppMenu compact />}
      renderFlyout={renderCardFlyout}
      closeKey={`${opened}|${taskPeek ?? ""}`}
      keepKey={keepKey}
      landed={landed}
      onDock={(next) => setPref("sidebarDock", next)}
    />
  );
}

const CARD_SPACES = 6;
const SPACE_KEY = "space:";
const SPACES_FLYOUT = "spaces";

function cardSpaces(spaces: readonly SpaceItem[]): readonly SpaceItem[] {
  const shown = spaces.slice(0, CARD_SPACES);
  const open = spaces.find((space) => space.active);
  if (open === undefined || shown.includes(open)) return shown;
  return [...shown.slice(0, CARD_SPACES - 1), open];
}

function renderCardFlyout(key: string): ReactNode {
  if (key === SPACES_FLYOUT) return <SpacesPlace />;
  if (key === "chats") return <ActivePlace />;
  return isCardKey(key) ? <PlaceBody place={CARD_PLACE[key]} /> : null;
}

function useActiveSignal(): {
  readonly label: string;
  readonly approvals: number;
  readonly working: boolean;
} {
  const inbox = useStore((s) => s.inbox.view);
  const approvals = useMemo(() => (inbox ? approvalsOf(inbox).length : 0), [inbox]);
  const working = useStore((s) => selectWorkingChatIds(s).size > 0);
  if (approvals > 0) return { label: `Active, ${approvals} to approve`, approvals, working };
  return { label: working ? "Active, working" : "Active", approvals, working };
}

type SidebarPlace = "spaces" | "automations" | "memory";

function placeOf(panel: string | null): SidebarPlace {
  return panel === "automations" || panel === "memory" ? panel : "spaces";
}

function returnToSpaces(): Promise<void> {
  const state = getState();
  if (state.currentSessionId !== null) return navigateToSession(state.currentSessionId);
  if (state.spaces.openSpaceKey !== null) return navigateToSpace(state.spaces.openSpaceKey);
  return navigateHome();
}

function spaceCardDot(state: SpaceMarkState, unread: boolean): "warn" | "ink" | undefined {
  if (state === "blocked") return "warn";
  return unread ? "ink" : undefined;
}
