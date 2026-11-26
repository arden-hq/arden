import type { ComponentType } from "react";
import type { AppDestination } from "@/api/navigation";
import type { AppDestinationRef } from "@/lib/navigation/appDestination";
import { createPreparedRoute, type PreparedRoute } from "@/lib/navigation/preparedRoute";
import { AUTOMATION_DESTINATION, MEMORY_DESTINATION } from "@/lib/protocolValues/misc";
import type { PanelOpen, PanelState, RoutePanel } from "@/stores/workspace";

type RouteLoaders = Record<RoutePanel, () => Promise<ComponentType>>;
let loaders: RouteLoaders;

export function configureWorkspaceRoutes(routeLoaders: RouteLoaders): void {
  loaders = routeLoaders;
}

interface WorkspaceRoute<K extends RoutePanel> {
  readonly label: string;
  readonly route: PreparedRoute;
  readonly ownsRail: boolean;
  readonly home: PanelOpen<K>;
  readonly link: AppDestinationRef;
  destination(workspace: PanelState<K>): AppDestination;
}

const preparedRoute = (panel: RoutePanel, label: string): PreparedRoute =>
  createPreparedRoute(() => loaders[panel](), `Loading ${label}…`);

export const WORKSPACE_ROUTES: { readonly [K in RoutePanel]: WorkspaceRoute<K> } = {
  automations: {
    label: "Automations",
    route: preparedRoute("automations", "Automations"),
    ownsRail: false,
    home: { panel: "automations", target: null },
    link: { kind: "automation", automation_ref: undefined },
    destination: (workspace) => ({
      kind: "automation",
      target:
        workspace.current === null
          ? { kind: AUTOMATION_DESTINATION.list }
          : { kind: AUTOMATION_DESTINATION.automation, task_id: workspace.current }
    })
  },
  memory: {
    label: "Memory",
    route: preparedRoute("memory", "Memory"),
    ownsRail: false,
    home: { panel: "memory", target: null },
    link: { kind: "memory", path: undefined },
    destination: (workspace) => ({
      kind: "memory",
      target:
        workspace.current === null
          ? { kind: MEMORY_DESTINATION.index }
          : { kind: MEMORY_DESTINATION.page, path: workspace.current }
    })
  }
};

export function routeDestination<K extends RoutePanel>(workspace: PanelState<K>): AppDestination {
  const route: WorkspaceRoute<K> = WORKSPACE_ROUTES[workspace.panel];
  return route.destination(workspace);
}
