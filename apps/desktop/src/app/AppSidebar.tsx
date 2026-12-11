import { AppMenu } from "@/components/workspace/AppMenu";
import { SidebarPlaceSlot } from "@/components/workspace/SidebarPlaceSlot";
import { WorkspaceRail, WorkspaceRailFooter } from "@/components/workspace/WorkspaceRail";
import { useStore } from "@/stores";
import { SpacesPlace } from "@/features/sessions";

export function AppSidebar(): React.JSX.Element {
  return (
    <WorkspaceRail label="Sidebar">
      <SidebarBody />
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
