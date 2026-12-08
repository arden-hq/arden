import { settingsTargetMeta, type AppSettingsTargetId } from "@arden-hq/protocol/destinations";
import type { SettingsTabId } from "@/stores/pref-types";
import type { State } from "@/stores/types";

interface AutomationTarget {
  readonly id: string;
  readonly run: AutomationTargetRun | null;
}

type AutomationTargetRun = "latest";
interface MemoryTarget {
  readonly path: string;
  readonly anchor: string | null;
}

interface Panels {
  settings: {
    readonly tab: SettingsTabId | null;
    readonly target: AppSettingsTargetId | null;
    readonly arrival: number;
  };
  automations: { readonly target: AutomationTarget | null; readonly current: string | null };
  memory: { readonly target: MemoryTarget | null; readonly current: string | null };
}

interface Opens {
  settings: Pick<Panels["settings"], "tab" | "target">;
  automations: Pick<Panels["automations"], "target">;
  memory: Pick<Panels["memory"], "target">;
}

export type WorkspacePanel = keyof Panels;

type PanelStates = { [K in WorkspacePanel]: { readonly panel: K } & Panels[K] };
type PanelOpens = { [K in WorkspacePanel]: { readonly panel: K } & Opens[K] };
export type Workspace = PanelStates[WorkspacePanel];

export type WorkspaceOpen = PanelOpens[WorkspacePanel];
export type PanelState<K extends WorkspacePanel> = PanelStates[K];
export type PanelOpen<K extends WorkspacePanel> = PanelOpens[K];
export type RoutePanel = Exclude<WorkspacePanel, "settings">;
export type CurrentPanel = Extract<Workspace, { readonly current: string | null }>["panel"];

export const panelOf = <K extends WorkspacePanel>(
  workspace: Workspace | null,
  panel: K
): PanelState<K> | null => (isPanel(workspace, panel) ? workspace : null);

function isPanel<K extends WorkspacePanel>(
  workspace: Workspace | null,
  panel: K
): workspace is PanelState<K> {
  return workspace?.panel === panel;
}

export function reduceOpenPanel(
  state: Pick<State, "workspace">,
  open: WorkspaceOpen
): Pick<State, "workspace"> {
  const previous = state.workspace;
  switch (open.panel) {
    case "settings": {
      const target = open.target;
      const tab = target !== null ? settingsTargetMeta(target).tab : open.tab;
      const arrival = previous?.panel === "settings" ? previous.arrival + 1 : 1;
      return { workspace: { panel: "settings", tab, target, arrival } };
    }
    case "automations":
      return {
        workspace: {
          panel: "automations",
          target: open.target,
          current: previous?.panel === "automations" ? previous.current : null
        }
      };
    case "memory":
      return {
        workspace: {
          panel: "memory",
          target: open.target,
          current: previous?.panel === "memory" ? previous.current : null
        }
      };
  }
}

export function reduceClosePanel(
  state: Pick<State, "workspace">,
  panel: WorkspacePanel
): Pick<State, "workspace"> {
  return { workspace: state.workspace?.panel === panel ? null : state.workspace };
}

export function reduceClearPanelTarget(
  state: Pick<State, "workspace">,
  panel: RoutePanel
): Pick<State, "workspace"> {
  const workspace = state.workspace;
  if (workspace === null || workspace.panel !== panel) return state;
  return { workspace: { ...workspace, target: null } };
}

export function reduceSetPanelCurrent(
  state: Pick<State, "workspace">,
  panel: CurrentPanel,
  current: string | null
): Pick<State, "workspace"> {
  const workspace = state.workspace;
  if (workspace === null || workspace.panel !== panel) return state;
  return { workspace: { ...workspace, current } };
}
