import { fetchInbox } from "@/actions/inbox-view";
import { AppMenu } from "@/components/workspace/AppMenu";
import { SPACE_CARD_MARK_SIZE } from "@/components/domain/space-mark/SpaceMark";
import { SidebarCard } from "@/components/workspace/SidebarCard";
import { SidebarPlaceSlot } from "@/components/workspace/SidebarPlaceSlot";
import { WorkspaceRail, WorkspaceRailFooter } from "@/components/workspace/WorkspaceRail";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";
import { useStore } from "@/stores";
import { SpacesPlace, SpaceTile, useSpaces, type SpaceItem } from "@/features/sessions";
import { WORKSPACE_PANEL } from "@/stores/workspace";
import { SIDEBAR_DOCK_SIDE } from "@/stores/pref-types";

const INBOX_POLL_MS = 30_000;

export function AppSidebar({
  collapsed,
  settled
}: {
  readonly collapsed: boolean;
  readonly settled: boolean;
}): React.JSX.Element {
  useVisibilityPoll(() => void fetchInbox(), INBOX_POLL_MS);
  return (
    <WorkspaceRail label="Sidebar">
      {!(collapsed && settled) && <SidebarBody />}
      <WorkspaceRailFooter label="Arden">
        <AppMenu />
      </WorkspaceRailFooter>
    </WorkspaceRail>
  );
}

function SidebarBody() {
  const place = useStore((s) => s.workspace?.panel ?? null);
  if (place === WORKSPACE_PANEL.automations) return <SidebarPlaceSlot label="Automations" />;
  if (place === WORKSPACE_PANEL.memory) return <SidebarPlaceSlot label="Memory" />;
  return <SpacesPlace />;
}

export function AppSidebarCard({ collapsed }: { readonly collapsed: boolean }): React.JSX.Element {
  const dock = useStore((s) => s.prefs.sidebarDock);
  const setPref = useStore((s) => s.setPref);
  const spaces = useSpaces();
  const tipSide = dock.side === SIDEBAR_DOCK_SIDE.left ? "right" : "left";
  return (
    <SidebarCard
      collapsed={collapsed}
      dock={dock}
      foot={<AppMenu compact />}
      onDock={(next) => setPref("sidebarDock", next)}
    >
      {cardSpaces(spaces).map((space) => (
        <SpaceTile
          key={space.space.key}
          space={space}
          tipSide={tipSide}
          markSize={SPACE_CARD_MARK_SIZE}
          dot
          data-tour={`space:${space.space.key}`}
        />
      ))}
    </SidebarCard>
  );
}

const CARD_SPACES = 6;

function cardSpaces(spaces: readonly SpaceItem[]): readonly SpaceItem[] {
  const shown = spaces.slice(0, CARD_SPACES);
  const open = spaces.find((space) => space.active);
  if (open === undefined || shown.includes(open)) return shown;
  return [...shown.slice(0, CARD_SPACES - 1), open];
}
