import type { ValueTable } from "@/lib/valueTable";
import type { SettingsTabId } from "@/stores/pref-types";
import type { State } from "@/stores/types";

interface AutomationTarget {
  readonly id: string;
  readonly run: AutomationTargetRun | null;
}

export const AUTOMATION_TARGET_RUN = { latest: "latest" } as const;
type AutomationTargetRun = (typeof AUTOMATION_TARGET_RUN)[keyof typeof AUTOMATION_TARGET_RUN];
interface MemoryTarget {
  readonly path: string;
  readonly anchor: string | null;
}

interface Panels {
  settings: { readonly tab: SettingsTabId | null };
  automations: { readonly target: AutomationTarget | null; readonly current: string | null };
  memory: { readonly target: MemoryTarget | null; readonly current: string | null };
}

interface Opens {
  settings: Panels["settings"];
  automations: Pick<Panels["automations"], "target">;
  memory: Pick<Panels["memory"], "target">;
}

export type WorkspacePanel = keyof Panels;

export const WORKSPACE_PANEL: ValueTable<WorkspacePanel> = {
  memory: "memory",
  settings: "settings",
  automations: "automations"
};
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
    case WORKSPACE_PANEL.settings:
      return { workspace: open };
    case WORKSPACE_PANEL.automations:
      return {
        workspace: {
          panel: "automations",
          target: open.target,
          current: previous?.panel === WORKSPACE_PANEL.automations ? previous.current : null
        }
      };
    case WORKSPACE_PANEL.memory:
      return {
        workspace: {
          panel: "memory",
          target: open.target,
          current: previous?.panel === WORKSPACE_PANEL.memory ? previous.current : null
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
