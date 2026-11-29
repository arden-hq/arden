import { AppMenu } from "@/components/workspace/AppMenu";
import { SPACE_CARD_MARK_SIZE } from "@/components/domain/space-mark/SpaceMark";
import { SidebarCard } from "@/components/workspace/SidebarCard";
import { SidebarPlaceSlot } from "@/components/workspace/SidebarPlaceSlot";
import { WorkspaceRail, WorkspaceRailFooter } from "@/components/workspace/WorkspaceRail";
import { useStore } from "@/stores";
import { SpacesPlace, SpaceTile, useSpaces } from "@/features/sessions";
import { SIDEBAR_DOCK_SIDE } from "@/stores/pref-types";

export function AppSidebar({
  collapsed,
  settled
}: {
  readonly collapsed: boolean;
  readonly settled: boolean;
}): React.JSX.Element {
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
  if (place === "automations") return <SidebarPlaceSlot label="Automations" />;
  if (place === "memory") return <SidebarPlaceSlot label="Memory" />;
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
      {spaces.map((space) => (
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
