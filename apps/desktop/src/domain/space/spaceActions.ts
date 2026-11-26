import {
  AGENT_CHECKED,
  AGENT_ERROR,
  AGENT_RUNNING,
  SPACE_AGENT,
  SPACE_PAGE,
  type SpaceAgentStatus,
  type SpacePage
} from "@arden-hq/protocol/spaces";
import {
  BookOpen01,
  Folder,
  Link01,
  MessageSquare,
  PaintBoard,
  Pencil,
  Trash2,
  type ArdenIcon
} from "@/components/icons";
import { formatRelativePastAgo } from "@/lib/format/format";
import { formatClock } from "@arden-hq/std/time";
import type { SpaceDetail } from "@/api/spaces";
import type { SpaceKind } from "@arden-hq/protocol/spaces";
import { SPACE_KIND } from "@/lib/protocolValues/spaces";

function clock(value: string): string {
  return formatClock(new Date(value));
}

const SPACE_BANDS = ["destinations", "change", "panels", "danger"] as const;
type SpaceActionBand = (typeof SPACE_BANDS)[number];
const DANGER_BAND: SpaceActionBand = SPACE_BANDS[3];

export function isDangerAction(action: { readonly band: SpaceActionBand }): boolean {
  return action.band === DANGER_BAND;
}

export const SPACE_ACTION_AVAILABILITY_STATE = {
  absent: "absent",
  disabled: "disabled",
  available: "available"
} as const;

type SpaceActionAvailability =
  | { readonly state: typeof SPACE_ACTION_AVAILABILITY_STATE.available }
  | { readonly state: typeof SPACE_ACTION_AVAILABILITY_STATE.disabled; readonly reason: string }
  | { readonly state: typeof SPACE_ACTION_AVAILABILITY_STATE.absent };

interface SpaceActionShortcut {
  readonly keys: readonly string[];
}

export const SPACE_PANEL = { chats: "chats", mark: "mark" } as const;
type SpacePanel = (typeof SPACE_PANEL)[keyof typeof SPACE_PANEL];

const SPACE_REACH = { aimed: "aimed", typed: "typed" } as const;
type SpaceReach = (typeof SPACE_REACH)[keyof typeof SPACE_REACH];

export const SPACE_ACTION_ID = {
  archive: "archive",
  mark: "mark",
  chats: "chats",
  openSpace: "open-space",
  openMemory: "open-memory",
  copyLink: "copy-link",
  newChat: "new-chat",
  rename: "rename"
} as const;

type SpaceActionId = (typeof SPACE_ACTION_ID)[keyof typeof SPACE_ACTION_ID];
type SpaceDestinationId = typeof SPACE_ACTION_ID.openSpace | typeof SPACE_ACTION_ID.openMemory;
type SpaceAsyncId =
  | typeof SPACE_ACTION_ID.copyLink
  | typeof SPACE_ACTION_ID.newChat
  | typeof SPACE_ACTION_ID.archive;

export const SPACE_ACTION_KIND = {
  destination: "destination",
  panel: "panel",
  async: "async",
  inlineEdit: "inline-edit"
} as const;

interface SpaceActionShape {
  readonly id: SpaceActionId;
  readonly label: string;
  readonly icon: ArdenIcon;
  readonly band: SpaceActionBand;
  readonly rank: number;
  readonly availability: SpaceActionAvailability;
  readonly keywords: readonly string[];
}

type SpaceAction =
  | (SpaceActionShape & {
      readonly kind: typeof SPACE_ACTION_KIND.destination;
      readonly id: SpaceDestinationId;
    })
  | (SpaceActionShape & {
      readonly kind: typeof SPACE_ACTION_KIND.panel;
      readonly panel: SpacePanel;
    })
  | (SpaceActionShape & {
      readonly kind: typeof SPACE_ACTION_KIND.inlineEdit;
      readonly edits: "name";
    })
  | (SpaceActionShape & {
      readonly kind: typeof SPACE_ACTION_KIND.async;
      readonly id: SpaceAsyncId;
      readonly trailing: SpaceActionShortcut | null;
    });

export type SpaceOfferedAction = Exclude<
  SpaceAction,
  { readonly availability: { readonly state: typeof SPACE_ACTION_AVAILABILITY_STATE.absent } }
>;

export type SpaceEffectAction = Extract<
  SpaceOfferedAction,
  { kind: typeof SPACE_ACTION_KIND.destination | typeof SPACE_ACTION_KIND.async }
>;

export interface SpaceActionTarget {
  readonly key: string;
  readonly kind: SpaceKind;
  readonly title: string;
  readonly page_path: string | null;
}

export interface SpaceActionContext {
  readonly space: SpaceActionTarget;
  readonly reach: SpaceReach;
  readonly mutable: boolean;
  readonly panels: readonly SpacePanel[];
  readonly atSpaceHome: boolean;
}

function agentStatus(detail: SpaceDetail): SpaceAgentStatus | undefined {
  return detail.agent.kind === SPACE_AGENT.on ? detail.agent.status : undefined;
}

function spaceCheckFailure(status: SpaceAgentStatus): string | null {
  if (status.running.kind === AGENT_RUNNING.running) return null;
  return status.last_error.kind === AGENT_ERROR.failed ? status.last_error.error : null;
}

export const pagePathOf = (page: SpacePage): string | null =>
  page.kind === SPACE_PAGE.bound ? page.path : null;

export function spaceActionTarget(
  space: Pick<SpaceDetail, "key" | "title" | "page">,
  kind: SpaceKind
): SpaceActionTarget {
  return { key: space.key, kind, title: space.title, page_path: pagePathOf(space.page) };
}

export const SPACE_FACT_MARK = {
  working: "working",
  failed: "failed",
  scheduled: "scheduled"
} as const;
export type SpaceFactMark = (typeof SPACE_FACT_MARK)[keyof typeof SPACE_FACT_MARK];

export interface SpaceFact {
  readonly label: string;
  readonly value: string;
  readonly tone: "danger" | null;
  readonly body: string | null;
  readonly mark: SpaceFactMark;
}

export function spaceFacts(detail: SpaceDetail): readonly SpaceFact[] {
  const agent = agentStatus(detail);
  if (!agent) return [];
  if (agent.running.kind === AGENT_RUNNING.running) {
    return [
      {
        label: "Working since",
        value: clock(agent.running.since),
        tone: null,
        body: null,
        mark: "working"
      }
    ];
  }
  if (agent.last_checked.kind !== AGENT_CHECKED.at) return [];
  const failed = spaceCheckFailure(agent);
  const facts: SpaceFact[] = [];
  if (failed) {
    facts.push({
      label: "Check failed",
      value: formatRelativePastAgo(agent.last_checked.at),
      tone: "danger",
      body: failed,
      mark: "failed"
    });
  }
  return facts;
}

const STALE = "This Space didn’t refresh. Try again first.";
const AVAILABLE: SpaceActionAvailability = { state: "available" };

function spaceActions(context: SpaceActionContext): readonly SpaceAction[] {
  const { space, reach, mutable, panels, atSpaceHome } = context;
  const writable: SpaceActionAvailability = mutable
    ? AVAILABLE
    : { state: "disabled", reason: STALE };

  const actions: SpaceAction[] = [];
  actions.push({
    kind: "destination",
    id: "open-space",
    label: "Open space",
    icon: Folder,
    band: "destinations",
    rank: 10,
    availability: atSpaceHome ? { state: "absent" } : AVAILABLE,
    keywords: ["open", "space", "room"]
  });
  actions.push({
    kind: "destination",
    id: "open-memory",
    label: "Open Memory",
    icon: BookOpen01,
    band: "destinations",
    rank: 30,
    availability: space.page_path ? AVAILABLE : writable,
    keywords: ["open", "memory", "page", "notes"]
  });
  actions.push({
    kind: "async",
    id: "copy-link",
    label: "Copy link",
    icon: Link01,
    band: "destinations",
    rank: 60,
    availability: AVAILABLE,
    trailing: null,
    keywords: ["copy", "link", "address", "reference"]
  });

  actions.push({
    kind: "inline-edit",
    id: "rename",
    label: "Rename",
    icon: Pencil,
    band: "change",
    rank: 10,
    availability: writable,
    edits: "name",
    keywords: ["rename", "title", "name"]
  });
  actions.push({
    kind: "panel",
    id: "mark",
    label: "Change orb",
    icon: PaintBoard,
    band: "change",
    rank: 20,
    availability: panels.includes("mark") ? writable : { state: "absent" },
    panel: "mark",
    keywords: ["orb", "mark", "colour", "color", "look", "icon"]
  });
  actions.push({
    kind: "async",
    id: "new-chat",
    label: "New chat",
    icon: MessageSquare,
    band: "change",
    rank: 30,
    availability: atSpaceHome ? { state: "absent" } : writable,
    trailing: { keys: ["⌘", "N"] },
    keywords: ["new", "chat", "start"]
  });

  actions.push({
    kind: "panel",
    id: "chats",
    label: "Chats",
    icon: MessageSquare,
    band: "panels",
    rank: 30,
    availability: panels.includes("chats") ? AVAILABLE : { state: "absent" },
    panel: "chats",
    keywords: ["chats", "conversations"]
  });

  const archiveAvailability: SpaceActionAvailability =
    reach === SPACE_REACH.typed || space.kind === SPACE_KIND.main ? { state: "absent" } : writable;
  actions.push({
    kind: "async",
    id: "archive",
    label: "Archive",
    icon: Trash2,
    band: DANGER_BAND,
    rank: 10,
    availability: archiveAvailability,
    trailing: null,
    keywords: ["archive", "set", "aside", "remove", "space"]
  });

  return actions.sort(
    (left, right) =>
      SPACE_BANDS.indexOf(left.band) - SPACE_BANDS.indexOf(right.band) || left.rank - right.rank
  );
}

export function spaceActionsOffered(context: SpaceActionContext): readonly SpaceOfferedAction[] {
  return spaceActions(context).filter(
    (action): action is SpaceOfferedAction =>
      action.availability.state !== SPACE_ACTION_AVAILABILITY_STATE.absent
  );
}

export interface SpaceActionBandRows {
  readonly band: SpaceActionBand;
  readonly actions: readonly SpaceOfferedAction[];
}

export function spaceActionBands(
  actions: readonly SpaceOfferedAction[]
): readonly SpaceActionBandRows[] {
  return SPACE_BANDS.flatMap((band): SpaceActionBandRows[] => {
    const rows = actions.filter((action) => action.band === band);
    return rows.length > 0 ? [{ band, actions: rows }] : [];
  });
}
