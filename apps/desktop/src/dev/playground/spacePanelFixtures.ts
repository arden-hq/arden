import { RULE_DECISION_WORD } from "@arden-hq/protocol/permissions";
import type { SpaceMarkColour } from "@arden-hq/protocol/spaces";
import type { SpaceMarkState } from "@/components/domain/space-mark/causticRenderer";
import {
  Brain,
  Calendar,
  CheckList,
  GitPullRequest,
  Globe,
  Mail,
  MessageCircle,
  Terminal,
  TimeSchedule,
  Zap,
  type ArdenIcon
} from "@/components/icons";
import type { WorkState } from "@/domain/work/workState";

export const DEMO_STATES: readonly { readonly id: SpaceMarkState; readonly label: string }[] = [
  { id: "idle", label: "Idle" },
  { id: "working", label: "Working" },
  { id: "asking", label: "Asking" },
  { id: "finished", label: "Finished" },
  { id: "failed", label: "Failed" },
  { id: "stopped", label: "Stopped" }
];

export const DEMO_COLOURS: readonly { readonly id: SpaceMarkColour; readonly label: string }[] = [
  { id: "mono", label: "Mono" },
  { id: "sky", label: "Sky" },
  { id: "lavender", label: "Lavender" },
  { id: "mint", label: "Mint" },
  { id: "peach", label: "Peach" },
  { id: "aqua", label: "Aqua" },
  { id: "orchid", label: "Orchid" },
  { id: "butter", label: "Butter" }
];

export type DemoCaseId =
  | "typical"
  | "empty"
  | "no-tasks"
  | "no-automations"
  | "no-chats"
  | "too-many"
  | "read-only";

export const DEMO_CASES: readonly { readonly id: DemoCaseId; readonly label: string }[] = [
  { id: "typical", label: "Typical" },
  { id: "empty", label: "Empty" },
  { id: "no-tasks", label: "No tasks" },
  { id: "no-automations", label: "No automations" },
  { id: "no-chats", label: "No chats" },
  { id: "too-many", label: "Too many" },
  { id: "read-only", label: "Read-only" }
];

export interface DemoTask {
  readonly id: string;
  readonly title: string;
  readonly state: WorkState;
  readonly detail?: string;
  readonly meta?: string;
}

export interface DemoAutomation {
  readonly id: string;
  readonly title: string;
  readonly icon: ArdenIcon;
  readonly meta: string;
  readonly running?: boolean;
}

export interface DemoChat {
  readonly id: string;
  readonly title: string;
  readonly unread?: boolean;
  readonly working?: boolean;
}

export interface SpacePreset {
  readonly title: string;
  readonly initialBrief: string;
  readonly memoryCount: number;
  readonly rulesCount: number;
  readonly openTasks: readonly DemoTask[];
  readonly finishedTasks: readonly DemoTask[];
  readonly automations: readonly DemoAutomation[];
  readonly chats: readonly DemoChat[];
  readonly totalChats: number;
  readonly mutable?: boolean;
  readonly maxHeight?: number;
}

export const DEFAULT_BRIEF =
  "Track job search, personal tooling experiments, and billing follow-ups. Keep replies direct, cite exact figures, and flag anything needing my decision.";

const LONG_BRIEF =
  "Coordinate Q4 release readiness across desktop, CLI, protocol schemas, and external partner integrations. Always verify migration scripts against a staging snapshot, call out breaking payload changes, summarize open security blockers at the top of every report, and keep release notes concise enough for a single changelog screen.";

export const MAIN_OPEN_TASKS: readonly DemoTask[] = [
  { id: "t-billing", title: "Audit Q3 billing discrepancy", state: "needs_you" },
  { id: "t-aws", title: "Resolve the $988.04 AWS bill", state: "waiting", meta: "Tomorrow 9:00" }
];

export const LAUNCH_OPEN_TASKS: readonly DemoTask[] = [
  {
    id: "t-release",
    title: "Draft Launch 2.0 release notes",
    state: "working",
    detail: "Reading recent pull requests…"
  },
  { id: "t-legal", title: "Get legal sign-off on press kit", state: "waiting", meta: "Fri 10:00" }
];

const MANY_OPEN_TASKS: readonly DemoTask[] = [
  {
    id: "tm-1",
    title: "Approve production database failover drill for eu-central-1",
    state: "needs_you"
  },
  {
    id: "tm-2",
    title: "Audit macOS notarization pipeline and hardened runtime entitlements",
    state: "working",
    detail: "Inspecting signing logs…"
  },
  {
    id: "tm-3",
    title: "Reconcile Stripe webhook retry spikes after schema v14 rollout",
    state: "stopped"
  },
  {
    id: "tm-4",
    title: "Confirm press embargo timing with design partners",
    state: "waiting",
    meta: "Thu 11:00"
  },
  {
    id: "tm-5",
    title: "Benchmark cold-start latency on Apple Silicon and Intel builds",
    state: "waiting",
    meta: "Fri 14:00"
  },
  {
    id: "tm-6",
    title: "Verify OAuth token refresh behavior across offline sleep cycles",
    state: "open"
  },
  { id: "tm-7", title: "Prepare rollback checklist for Space sync migration", state: "open" },
  {
    id: "tm-8",
    title: "Review accessibility focus rings across nested peek drawers",
    state: "open"
  },
  {
    id: "tm-9",
    title: "Consolidate Electron IPC retry backoff policy across workers",
    state: "open"
  },
  {
    id: "tm-10",
    title: "Document dark and light matte glow tokens for component authors",
    state: "open"
  }
];

export const FINISHED_TASKS: readonly DemoTask[] = [
  { id: "t-done-1", title: "Export Q2 invoice receipts", state: "done" },
  { id: "t-done-2", title: "Verify domain DNS migration", state: "done" }
];

const MANY_FINISHED_TASKS: readonly DemoTask[] = [
  ...FINISHED_TASKS,
  { id: "t-done-3", title: "Rotate staging API signing keys", state: "done" },
  { id: "t-done-4", title: "Archive deprecated telemetry dashboards", state: "done" },
  { id: "t-done-5", title: "Backfill Space memory index for workspace v3", state: "done" },
  { id: "t-done-6", title: "Publish macOS arm64 beta delta update", state: "done" }
];

export const DEMO_AUTOMATIONS: readonly DemoAutomation[] = [
  { id: "a-inbox", title: "Morning inbox digest", icon: Mail, meta: "Ran 2h ago" },
  { id: "a-aws", title: "Weekly AWS cost check", icon: TimeSchedule, meta: "Mon 9:00" },
  { id: "a-pr", title: "PR changelog watcher", icon: GitPullRequest, meta: "Ran 18m ago" }
];

const MANY_AUTOMATIONS: readonly DemoAutomation[] = [
  { id: "am-1", title: "Morning inbox digest and priority triage", icon: Mail, meta: "Ran 2h ago" },
  { id: "am-2", title: "Weekly AWS cost anomaly check", icon: TimeSchedule, meta: "Mon 9:00" },
  {
    id: "am-3",
    title: "Release branch pull request audit",
    icon: GitPullRequest,
    meta: "Running",
    running: true
  },
  { id: "am-4", title: "Pre-standup calendar brief", icon: Calendar, meta: "In 45m" },
  { id: "am-5", title: "Nightly memory graph cleanup", icon: Brain, meta: "Ran 8h ago" },
  { id: "am-6", title: "Stalled task reminder sweep", icon: CheckList, meta: "Daily 18:00" },
  { id: "am-7", title: "Quiet thread follow-up check", icon: MessageCircle, meta: "Ran 1d ago" },
  { id: "am-8", title: "Stripe billing webhook listener", icon: Zap, meta: "Ran 12m ago" }
];

export const DEMO_CHATS: readonly DemoChat[] = [
  { id: "c-1", title: "Review Job Inbox sync", unread: true },
  { id: "c-2", title: "Website inspection session" },
  { id: "c-3", title: "Axiom interview practice" },
  { id: "c-4", title: "Treg AI people-search tool and setup" }
];

const MANY_CHATS: readonly DemoChat[] = [
  {
    id: "cm-1",
    title: "Investigate Space panel scroll clipping under compact window heights",
    working: true
  },
  { id: "cm-2", title: "Draft Q4 launch retrospective and incident timeline", unread: true },
  { id: "cm-3", title: "Compare desktop auto-updater delta package sizes" },
  { id: "cm-4", title: "Migrate legacy permission rules to Space-scoped policies" }
];

export const ALL_DEMO_CHATS: readonly DemoChat[] = [
  ...MANY_CHATS,
  ...DEMO_CHATS,
  { id: "c-5", title: "Analyze Twitter posts and writing style" },
  { id: "c-6", title: "Compare flight options to Tokyo" },
  { id: "c-7", title: "Draft Q3 expense summary" },
  { id: "c-8", title: "Debug local Postgres migration" },
  { id: "c-9", title: "Audit keyboard shortcut collisions on macOS" },
  { id: "c-10", title: "Review onboarding copy for new Spaces" }
];

export const DEMO_RULES = [
  {
    id: "r-1",
    icon: Mail,
    label: "Read Gmail messages",
    decision: RULE_DECISION_WORD.allow,
    warn: false
  },
  { id: "r-2", icon: Mail, label: "Send email", decision: RULE_DECISION_WORD.ask, warn: true },
  {
    id: "r-3",
    icon: Terminal,
    label: "Run local test checks",
    decision: RULE_DECISION_WORD.allow,
    warn: false
  },
  {
    id: "r-4",
    icon: Globe,
    label: "Browse external links",
    decision: RULE_DECISION_WORD.allow,
    warn: false
  }
] as const;

export const CASE_PRESETS: Record<DemoCaseId, SpacePreset> = {
  typical: {
    title: "Main",
    initialBrief: DEFAULT_BRIEF,
    memoryCount: 14,
    rulesCount: 4,
    openTasks: MAIN_OPEN_TASKS,
    finishedTasks: FINISHED_TASKS,
    automations: DEMO_AUTOMATIONS,
    chats: DEMO_CHATS,
    totalChats: 18
  },
  empty: {
    title: "New Space",
    initialBrief: "",
    memoryCount: 0,
    rulesCount: 0,
    openTasks: [],
    finishedTasks: [],
    automations: [],
    chats: [],
    totalChats: 0
  },
  "no-tasks": {
    title: "Garden",
    initialBrief: "Seasonal planting notes, watering reminders, and nursery orders.",
    memoryCount: 4,
    rulesCount: 0,
    openTasks: [],
    finishedTasks: [],
    automations: [
      { id: "g-1", title: "Morning frost alert", icon: Calendar, meta: "Daily 6:30" },
      { id: "g-2", title: "Weekly watering schedule", icon: TimeSchedule, meta: "Sun 8:00" },
      { id: "g-3", title: "Nursery order confirmations", icon: Mail, meta: "Ran 3d ago" }
    ],
    chats: [
      { id: "nt-1", title: "Spring raised bed layout" },
      { id: "nt-2", title: "Tomato varieties for balcony", unread: true },
      { id: "nt-3", title: "Soil pH test notes" }
    ],
    totalChats: 3
  },
  "no-automations": {
    title: "Research",
    initialBrief: "Deep dives, benchmarks, and architecture memos. Prefer primary sources.",
    memoryCount: 11,
    rulesCount: 2,
    openTasks: MAIN_OPEN_TASKS,
    finishedTasks: FINISHED_TASKS,
    automations: [],
    chats: [...DEMO_CHATS, { id: "na-5", title: "Compare SQLite WAL checkpoint modes" }],
    totalChats: 12
  },
  "no-chats": {
    title: "Ops Watch",
    initialBrief: "Background checks and billing watchdogs. Notify only on anomalies.",
    memoryCount: 6,
    rulesCount: 3,
    openTasks: MAIN_OPEN_TASKS,
    finishedTasks: [],
    automations: DEMO_AUTOMATIONS,
    chats: [],
    totalChats: 0
  },
  "too-many": {
    title: "Launch 2.0 — Core Platform Release",
    initialBrief: LONG_BRIEF,
    memoryCount: 128,
    rulesCount: 14,
    openTasks: MANY_OPEN_TASKS,
    finishedTasks: MANY_FINISHED_TASKS,
    automations: MANY_AUTOMATIONS,
    chats: MANY_CHATS,
    totalChats: 42,
    maxHeight: 620
  },
  "read-only": {
    title: "Shared Handbook",
    initialBrief:
      "Read-only company engineering standards and release policies synced from the main workspace.",
    memoryCount: 22,
    rulesCount: 4,
    openTasks: MAIN_OPEN_TASKS.slice(1),
    finishedTasks: FINISHED_TASKS,
    automations: DEMO_AUTOMATIONS.slice(1, 3),
    chats: DEMO_CHATS.slice(0, 3),
    totalChats: 3,
    mutable: false
  }
};
