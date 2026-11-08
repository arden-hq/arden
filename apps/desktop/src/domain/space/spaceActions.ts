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
import type { SpaceDetail, SpaceSummary } from "@/api/spaces";

function clock(value: string): string {
  return formatClock(new Date(value));
}

const SPACE_BANDS = ["destinations", "change", "panels", "danger"] as const;
type SpaceActionBand = (typeof SPACE_BANDS)[number];

type SpaceActionAvailability =
  | { readonly state: "available" }
  | { readonly state: "disabled"; readonly reason: string }
  | { readonly state: "absent" };

interface SpaceActionShortcut {
  readonly keys: readonly string[];
}

interface SpaceActionUndo {
  readonly label: string;
  readonly reverses: "archive";
}

type SpacePanel = "chats" | "mark";

type SpaceReach = "aimed" | "typed";

type SpaceDestinationId = "open-space" | "open-memory";
type SpaceAsyncId = "copy-link" | "new-chat" | "archive";
type SpaceActionId = SpaceDestinationId | SpaceAsyncId | SpacePanel | "rename";

interface SpaceActionShape {
  readonly id: SpaceActionId;
  readonly label: string;
  readonly icon: ArdenIcon;
  readonly band: SpaceActionBand;
  readonly rank: number;
  readonly availability: SpaceActionAvailability;
  readonly tone?: "danger";
  readonly keywords: readonly string[];
}

type SpaceAction =
  | (SpaceActionShape & {
      readonly kind: "destination";
      readonly id: SpaceDestinationId;
    })
  | (SpaceActionShape & {
      readonly kind: "panel";
      readonly panel: SpacePanel;
    })
  | (SpaceActionShape & { readonly kind: "inline-edit"; readonly edits: "name" })
  | (SpaceActionShape & {
      readonly kind: "async";
      readonly id: SpaceAsyncId;
      readonly trailing?: SpaceActionShortcut;
      readonly undo?: SpaceActionUndo;
    });

export type SpaceOfferedAction = Exclude<
  SpaceAction,
  { readonly availability: { readonly state: "absent" } }
>;

export type SpaceEffectAction = Extract<SpaceOfferedAction, { kind: "destination" | "async" }>;

export interface SpaceActionTarget {
  readonly key: string;
  readonly title: string;
  readonly page_path: string | null;
}

export interface SpaceActionContext {
  readonly space: SpaceActionTarget;
  readonly reach: SpaceReach;
  readonly mutable?: boolean | undefined;
  readonly panels?: readonly SpacePanel[] | undefined;
  readonly atSpaceHome?: boolean | undefined;
  readonly onlySpace?: boolean | undefined;
}

function spaceCheckFailure(detail: SpaceDetail): string | null {
  return detail.agent?.running_since ? null : (detail.agent?.last_error ?? null);
}

export function spaceActionTarget(space: SpaceDetail | SpaceSummary): SpaceActionTarget {
  return { key: space.key, title: space.title, page_path: space.page_path };
}

export type SpaceFactMark = "working" | "failed" | "scheduled";

export interface SpaceFact {
  readonly label: string;
  readonly value?: string;
  readonly tone?: "danger";
  readonly body?: string;
  readonly mark: SpaceFactMark;
}

export function spaceFacts(detail: SpaceDetail): readonly SpaceFact[] {
  const agent = detail.agent;
  if (!agent) return [];
  if (agent.running_since) {
    return [{ label: "Working since", value: clock(agent.running_since), mark: "working" }];
  }
  if (!agent.last_checked) return [];
  const failed = spaceCheckFailure(detail);
  const facts: SpaceFact[] = [];
  if (failed) {
    facts.push({
      label: "Check failed",
      value: formatRelativePastAgo(agent.last_checked),
      tone: "danger",
      body: failed,
      mark: "failed"
    });
  }
  if (agent.next_check) {
    facts.push({ label: "Next check", value: clock(agent.next_check), mark: "scheduled" });
  }
  return facts;
}

const KEEP_ONE = "Keep at least one Space.";
const STALE = "This Space didn’t refresh — try again first.";
const AVAILABLE: SpaceActionAvailability = { state: "available" };

const ARCHIVE_UNDO: SpaceActionUndo = { label: "Undo", reverses: "archive" };

function spaceActions(context: SpaceActionContext): readonly SpaceAction[] {
  const {
    space,
    reach,
    mutable = true,
    panels = [],
    atSpaceHome = false,
    onlySpace = false
  } = context;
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

  let archiveAvailability: SpaceActionAvailability = writable;
  if (reach === "typed") archiveAvailability = { state: "absent" };
  else if (onlySpace) archiveAvailability = { state: "disabled", reason: KEEP_ONE };
  actions.push({
    kind: "async",
    id: "archive",
    label: "Archive",
    icon: Trash2,
    band: "danger",
    rank: 10,
    tone: "danger",
    availability: archiveAvailability,
    undo: ARCHIVE_UNDO,
    keywords: ["archive", "set", "aside", "remove", "space"]
  });

  return actions.sort(
    (left, right) =>
      SPACE_BANDS.indexOf(left.band) - SPACE_BANDS.indexOf(right.band) || left.rank - right.rank
  );
}

export function spaceActionsOffered(context: SpaceActionContext): readonly SpaceOfferedAction[] {
  return spaceActions(context).filter(
    (action): action is SpaceOfferedAction => action.availability.state !== "absent"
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
