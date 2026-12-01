import { useState, type ReactNode } from "react";
import {
  APPROVAL_ACTION_DECISION,
  APPROVAL_ACTION_KIND,
  APPROVAL_ALTERNATIVE,
  APPROVAL_CARD_DETAIL
} from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import {
  QUESTION_PART,
  QUESTION_RESOLUTION,
  QUESTION_TEXT,
  RUN_BELONGS_TO,
  RUN_ORIGIN,
  RUN_QUESTION_CONTINUATION,
  RUN_QUESTION_STATUS,
  RUN_TASK_BINDING,
  type RunQuestion
} from "@arden-hq/protocol/runs";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { ApprovalDecisionRow } from "@/components/domain/ApprovalDecisionRow";
import { AskBlock } from "@/components/domain/AskBlock";
import { SpaceName } from "@/components/domain/space-mark/SpaceName";
import { TaskStateGlyph } from "@/components/domain/TaskStateGlyph";
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  DashedCircle,
  MoreHorizontal,
  RotateCcw,
  UserAdd01
} from "@/components/icons";
import { CORNER } from "@/components/layout/corners";
import { DatedEntries } from "@/components/layout/DatedEntries";
import { Card, Section, SectionGroup, SurfaceBody, SurfaceHead } from "@/components/layout/Layout";
import { SurfaceKindContext } from "@/components/layout/surfaceKindContext";
import { TaskNoteBody } from "@/components/layout/TaskNote";
import {
  TaskAskCard,
  TaskBriefPreview,
  TaskBriefToggle,
  TaskCapChoiceGroup,
  TaskCollapseSlot,
  TaskEvidencePill,
  TaskHero,
  TaskHistorySection,
  TaskLiveCard,
  TaskNoticeCard,
  TaskPeekStack,
  TaskPlainRows,
  TaskProseCard,
  TaskProseLine,
  TaskRule,
  TaskSkeletonBody,
  TaskSteerBar
} from "@/components/layout/TaskPeekLayout";
import { Button } from "@/components/ui/Button";
import { HeadTrigger, TriggerText } from "@/components/ui/HeadTrigger";
import { ListRow } from "@/components/ui/ListRow";
import { Markdown } from "@/components/ui/Markdown";
import { MotionMark } from "@/components/ui/MotionMark";
import { Reveal } from "@/components/ui/Reveal";
import { StatusMark } from "@/components/ui/StatusMark";
import { useCopy } from "@/hooks/useCopy";
import { ICON } from "@/lib/theme/icons";
import type { ApprovalState } from "@/stores/activity-types";
import type { PlaygroundScene } from "./scenes";

interface DemoHistoryEntry {
  readonly id: string;
  readonly at: string;
  readonly verb?: string;
  readonly content: ReactNode;
}

function PeekFrame({
  width,
  head,
  children,
  footer
}: {
  readonly width: number;
  readonly head: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}): React.JSX.Element {
  return (
    <SurfaceKindContext value="peek">
      <div
        className="surface-peek peek-ticket flex flex-col overflow-hidden"
        style={{ width }}
        {...CORNER.shell}
      >
        {head}
        <SurfaceBody kind="peek">{children}</SurfaceBody>
        {footer}
      </div>
    </SurfaceKindContext>
  );
}

function SpaceHeadButton({
  spaceKey,
  name,
  onClick
}: {
  readonly spaceKey: string;
  readonly name: string;
  readonly onClick?: () => void;
}): React.JSX.Element {
  return (
    <Button variant="ghost" size="sm" aria-label={`Open ${name}`} onClick={onClick}>
      <SpaceName spaceKey={spaceKey}>{name}</SpaceName>
    </Button>
  );
}

function PeekActions(): React.JSX.Element {
  return (
    <Button iconOnly variant="ghost" aria-label="Task actions" title="Task actions">
      <MoreHorizontal size={ICON.SM} />
    </Button>
  );
}

const NOOP = () => undefined;

const WORKING_INITIAL_HISTORY: readonly DemoHistoryEntry[] = [
  { id: "h1", at: "2026-12-01T07:20:00Z", verb: "Started", content: "from Job Inbox search" },
  {
    id: "h2",
    at: "2026-12-01T07:24:00Z",
    verb: "Note",
    content: "Compare against last week’s saved roles before touching ranking."
  },
  { id: "h3", at: "2026-12-01T07:28:00Z", verb: "Met", content: "No duplicate postings in results" }
];

function WorkingTaskDemo({ width }: { readonly width: number }): React.JSX.Element {
  const [view, setView] = useState<"main" | "activity">("main");
  const [stopped, setStopped] = useState(false);
  const [briefExpanded, setBriefExpanded] = useState(false);
  const [steer, setSteer] = useState("");
  const [history, setHistory] = useState<readonly DemoHistoryEntry[]>(WORKING_INITIAL_HISTORY);

  const sendNote = () => {
    const text = steer.trim();
    if (!text) return;
    setHistory((prev) => [
      { id: `note-${prev.length + 1}`, at: new Date().toISOString(), verb: "You", content: text },
      ...prev
    ]);
    setSteer("");
  };

  if (view === "activity") {
    return (
      <PeekFrame
        width={width}
        head={
          <SurfaceHead
            back={
              <Button
                iconOnly
                variant="ghost"
                aria-label="Back"
                title="Back"
                onClick={() => setView("main")}
              >
                <ChevronLeft size={ICON.SM} />
              </Button>
            }
            title="Activity"
            onClose={() => setView("main")}
            closeLabel="Back to Task"
          />
        }
      >
        <Reveal>
          <TaskPeekStack>
            <Section label="Now">
              <TaskPlainRows>
                <ListRow
                  density="compact"
                  lead={<MotionMark motion="relay" size={ICON.SM} className="text-accent" />}
                  label="Collecting baseline posting identities"
                  end={{ kind: "value", node: "1m" }}
                />
              </TaskPlainRows>
            </Section>
            <TaskRule />
            <Section label="Steps" meta="9">
              <TaskPlainRows>
                <ListRow
                  density="compact"
                  lead={<StepGlyph iconKey="search" errored={false} />}
                  label="Searched job board"
                  end={{ kind: "value", node: "14 postings" }}
                />
                <ListRow
                  density="compact"
                  lead={<StepGlyph iconKey="list" errored={false} />}
                  label="Compared 14 saved roles"
                />
                <ListRow
                  density="compact"
                  lead={<StepGlyph iconKey="edit" errored={false} />}
                  label="Updated dedupe key in search index"
                  end={{ kind: "value", node: "search.ts" }}
                />
                <ListRow
                  density="compact"
                  lead={<StepGlyph iconKey="terminal" errored={false} />}
                  label="Ran search dedupe tests"
                  end={{ kind: "value", node: "12 passed" }}
                />
              </TaskPlainRows>
            </Section>
            <TaskRule />
            <Section label="Helpers" meta="2 working">
              <TaskPlainRows>
                <ListRow
                  density="compact"
                  lead={<MotionMark motion="relay" size={ICON.SM} className="text-accent" />}
                  label="Snapshot last week’s saved queries"
                  detail="Reading 6 fixtures"
                  end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                  onClick={NOOP}
                />
                <ListRow
                  density="compact"
                  lead={<CheckCircle2 size={ICON.SM} className="text-ok" />}
                  label="Audit duplicate posting IDs"
                  detail="Wrote dedupe-check.md"
                  end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                  onClick={NOOP}
                />
              </TaskPlainRows>
            </Section>
          </TaskPeekStack>
        </Reveal>
      </PeekFrame>
    );
  }

  return (
    <PeekFrame
      width={width}
      head={
        <SurfaceHead
          back={<SpaceHeadButton spaceKey="job-applications" name="Job Applications" />}
          actions={<PeekActions />}
          onClose={NOOP}
          closeLabel="Close task panel"
        />
      }
      footer={
        <TaskSteerBar
          value={steer}
          onValueChange={setSteer}
          onSend={sendNote}
          onAttach={NOOP}
          disabled={false}
          busy={false}
          placeholder="Steer Arden or add a note…"
        />
      }
    >
      <TaskPeekStack>
        <TaskHero
          title="Test and finish the Job Inbox search redesign"
          glyph={<TaskStateGlyph state={stopped ? "stopped" : "working"} danger={stopped} />}
          label={stopped ? "Stopped" : "Working"}
          meta={stopped ? "just now" : "1m"}
          action={
            stopped ? (
              <Button size="sm" onClick={() => setStopped(false)}>
                Retry
              </Button>
            ) : (
              <Button size="sm" onClick={() => setStopped(true)}>
                Stop
              </Button>
            )
          }
        />

        <TaskCollapseSlot open={!stopped}>
          <TaskLiveCard
            footer={
              <ListRow
                density="compact"
                lead={<UserAdd01 size={ICON.SM} className="text-muted" aria-hidden />}
                label="2 helpers working"
                end={{
                  kind: "value",
                  node: (
                    <span className="inline-flex items-center gap-1">
                      <span>9 steps</span>
                      <ChevronRight size={ICON.SM} aria-hidden />
                    </span>
                  )
                }}
                onClick={() => setView("activity")}
              />
            }
          >
            <ListRow
              density="compact"
              lead={<StepGlyph iconKey="search" errored={false} />}
              label="Searched job board"
              end={{ kind: "value", node: "14 postings" }}
              onClick={() => setView("activity")}
            />
            <ListRow
              density="compact"
              lead={<StepGlyph iconKey="list" errored={false} />}
              label="Compared 14 saved roles"
              onClick={() => setView("activity")}
            />
            <ListRow
              density="compact"
              lead={
                <span className="inline-grid place-items-center size-3.5 flex-none" aria-hidden>
                  <span className="size-1.5 rounded-full bg-accent" />
                </span>
              }
              label={
                <span className="truncate font-medium text-ink dp-running-text">
                  Collecting baseline posting identities
                </span>
              }
              onClick={() => setView("activity")}
            />
          </TaskLiveCard>
        </TaskCollapseSlot>

        <Section label="Brief">
          <TaskProseCard>
            <TaskBriefPreview expanded={briefExpanded}>
              <TaskNoteBody kind="description">
                <Markdown
                  content={
                    "Search in Job Inbox returns duplicates and misses saved roles. Test the redesign against last week’s postings, fix what breaks, and ship it when results match the baseline.\n\nKeep query latency under 120ms and verify both title and company filters."
                  }
                  className="typeset-compact"
                />
              </TaskNoteBody>
            </TaskBriefPreview>
            <TaskBriefToggle
              expanded={briefExpanded}
              onToggle={() => setBriefExpanded((prev) => !prev)}
            />
          </TaskProseCard>
        </Section>

        <TaskRule />

        <Section label="Done when" meta="1 of 3 met">
          <TaskPlainRows>
            <ListRow
              density="compact"
              lead={<Check size={ICON.SM} className="text-ok" aria-hidden />}
              label="No duplicate postings in results"
              end={{ kind: "value", node: <TaskEvidencePill>dedupe-check.md</TaskEvidencePill> }}
            />
            <ListRow
              density="compact"
              lead={<DashedCircle size={ICON.SM} className="text-muted" aria-hidden />}
              label="Matches baseline on last week"
            />
            <ListRow
              density="compact"
              lead={<DashedCircle size={ICON.SM} className="text-muted" aria-hidden />}
              label="Change is merged"
            />
          </TaskPlainRows>
        </Section>

        <TaskRule />

        <TaskHistorySection label="History" meta={String(history.length)}>
          <DatedEntries label="History" entries={history} />
        </TaskHistorySection>
      </TaskPeekStack>
    </PeekFrame>
  );
}

const DEMO_EMAIL_APPROVAL: ApprovalState = {
  toolId: "demo-mail-1",
  toolName: "mail_send",
  presentation: null,
  path: null,
  diff: null,
  preview: null,
  status: "pending",
  source: null,
  askedAt: "2026-12-01T07:20:00Z",
  runId: null,
  sessionId: null,
  action: "Send email",
  rulePlaces: [],
  canAttachFolderToSpace: false,
  work: null,
  actions: {
    kind: APPROVAL_ACTION_KIND.permission,
    headline: "Send email to Marcus Chen",
    primary: { label: "Send", decision: APPROVAL_ACTION_DECISION.approve },
    reject: { label: DECISION_WORD.deny, decision: APPROVAL_ACTION_DECISION.reject },
    standing: [
      { label: DECISION_WORD.alwaysAllow, decision: APPROVAL_ACTION_DECISION.alwaysAllow }
    ],
    alternative: { kind: APPROVAL_ALTERNATIVE.none },
    editable: false,
    allows_shortcut: false,
    detail: { kind: APPROVAL_CARD_DETAIL.none }
  }
};

const DEMO_TASK_QUESTION: RunQuestion = {
  question_id: "demo-question-aws",
  run_id: "demo-run-aws",
  turn_id: "demo-turn-aws",
  session_id: "demo-session-aws",
  destination_session_id: "demo-session-aws",
  context: {
    origin: {
      kind: RUN_ORIGIN.task,
      item_id: "demo-task-aws",
      occurrence_id: "demo-occ-aws",
      chain_depth: 0
    },
    task: {
      kind: RUN_TASK_BINDING.task,
      item_id: "demo-task-aws",
      generation: 1
    },
    belongs_to: { kind: RUN_BELONGS_TO.own }
  },
  content: {
    prompt: "Approve sending this exact billing request to AWS Support?",
    detail: {
      kind: QUESTION_TEXT.given,
      text: "The draft also has the console steps to delete the still-billable disk and stopped server.\n\n[Review the request and deletion steps](file:///tmp/aws-billing-request.md)"
    },
    choices: [
      { id: "approve", label: "Approve request", detail: { kind: QUESTION_TEXT.none } },
      { id: "edit", label: "Edit request", detail: { kind: QUESTION_TEXT.none } }
    ],
    multiple: false
  },
  status: RUN_QUESTION_STATUS.open,
  resolution: { kind: QUESTION_RESOLUTION.unresolved },
  continuation: { kind: RUN_QUESTION_CONTINUATION.none },
  focus_choice: { kind: QUESTION_PART.none },
  permission_offer: { kind: QUESTION_PART.none },
  contract_proposal: { kind: QUESTION_PART.none },
  source_title: { kind: QUESTION_PART.none },
  continuity: { kind: QUESTION_PART.none },
  created_at: "2026-12-01T22:00:00Z",
  timer: { kind: QUESTION_PART.none }
};

function NeedsYouTaskDemo({ width }: { readonly width: number }): React.JSX.Element {
  const [emailDecision, setEmailDecision] = useState<string | null>(null);
  const [steer, setSteer] = useState("");
  const allHandled = emailDecision !== null;

  return (
    <PeekFrame
      width={width}
      head={
        <SurfaceHead
          back={<SpaceHeadButton spaceKey="main" name="Main" />}
          actions={
            <>
              {emailDecision !== null && (
                <Button
                  iconOnly
                  variant="ghost"
                  aria-label="Reset demo"
                  title="Reset demo"
                  onClick={() => {
                    setEmailDecision(null);
                  }}
                >
                  <RotateCcw size={ICON.SM} />
                </Button>
              )}
              <PeekActions />
            </>
          }
          onClose={NOOP}
          closeLabel="Close task panel"
        />
      }
      footer={
        <TaskSteerBar
          value={steer}
          onValueChange={setSteer}
          onSend={() => setSteer("")}
          onAttach={NOOP}
          disabled={false}
          busy={false}
          placeholder="Steer Arden or add a note…"
        />
      }
    >
      <TaskPeekStack>
        <TaskHero
          title="Draft Q1 vendor renewal replies"
          glyph={<TaskStateGlyph state={allHandled ? "working" : "needs_you"} />}
          label={allHandled ? "Working" : "Needs you"}
          meta="6m"
          action={<Button size="sm">Put on hold</Button>}
        />

        <TaskAskCard>
          <AskBlock question={DEMO_TASK_QUESTION} task={null} head={false} mutable />
        </TaskAskCard>

        {emailDecision === null ? (
          <TaskAskCard>
            <div className="min-w-0 grid gap-2.5">
              <div className="flex items-start gap-2 min-w-0 [&>svg]:mt-0.5 [&>svg]:flex-none [&>svg]:text-muted">
                <StepGlyph iconKey="mail" errored={false} />
                <span className="min-w-0 text-ink type-control [text-wrap:pretty]">
                  Send email to Marcus Chen
                </span>
              </div>
              <p className="min-w-0 m-0 px-3 py-2 rounded-tag bg-[var(--card)] shadow-[inset_0_0_0_1px_var(--line)] text-ink-soft text-label leading-[var(--leading-reading)]">
                <span className="block font-medium text-ink mb-0.5">Northwind renewal for Q1</span>
                Hi Marcus, we’d like to renew for another year at the current seat count. Could you
                send the updated order form by Friday?
              </p>
              <ApprovalDecisionRow
                approval={DEMO_EMAIL_APPROVAL}
                onDecision={(decision) => setEmailDecision(decision.replaceAll("_", " "))}
              >
                <Button size="sm" variant="ghost">
                  View in chat
                </Button>
              </ApprovalDecisionRow>
            </div>
          </TaskAskCard>
        ) : (
          <TaskNoticeCard>
            <p>Email to Marcus Chen: {emailDecision}.</p>
          </TaskNoticeCard>
        )}

        <Section label="Brief">
          <TaskProseCard>
            <TaskNoteBody kind="description">
              <p className="m-0">
                Draft renewal replies for Northwind, Fabrikam and Contoso. Keep current pricing
                where we can. Ask me before anything goes out.
              </p>
            </TaskNoteBody>
          </TaskProseCard>
        </Section>

        <TaskRule />

        <TaskHistorySection label="History" meta="3">
          <DatedEntries
            label="History"
            entries={[
              {
                id: "n1",
                at: "2026-12-01T07:10:00Z",
                verb: "Started",
                content: "Vendor renewals"
              },
              {
                id: "n2",
                at: "2026-12-01T07:14:00Z",
                verb: "Drafted",
                content: "3 renewal emails ready for review"
              }
            ]}
          />
        </TaskHistorySection>
      </TaskPeekStack>
    </PeekFrame>
  );
}

const STOPPED_UPDATE = `### Done

- Searched both inboxes for recent hiring mail; no new recruiter replies since yesterday.
- Logged 2 pending follow-ups for Friday.`;

function StoppedTaskDemo({ width }: { readonly width: number }): React.JSX.Element {
  const [copied, copy] = useCopy();
  const [steer, setSteer] = useState("");

  return (
    <PeekFrame
      width={width}
      head={
        <SurfaceHead
          back={<SpaceHeadButton spaceKey="job-applications" name="Job Applications" />}
          actions={<PeekActions />}
          onClose={NOOP}
          closeLabel="Close task panel"
        />
      }
      footer={
        <TaskSteerBar
          value={steer}
          onValueChange={setSteer}
          onSend={() => setSteer("")}
          onAttach={NOOP}
          disabled={false}
          busy={false}
        />
      }
    >
      <TaskPeekStack>
        <TaskHero
          title="Monitor submitted applications and hiring outreach"
          glyph={<TaskStateGlyph state="stopped" danger />}
          label="Stopped"
          meta="24d ago"
          action={<Button size="sm">Retry</Button>}
        />

        <TaskNoticeCard tone="danger">
          <p>OpenAI WebSocket handshake failed with status 403</p>
        </TaskNoticeCard>

        <Section
          label="Latest update"
          end={{
            kind: "text",
            node: (
              <Button textRole="metadata" onClick={() => void copy(STOPPED_UPDATE)}>
                {copied ? "Copied" : "Copy"}
              </Button>
            )
          }}
        >
          <TaskProseCard>
            <TaskNoteBody kind="update">
              <Markdown content={STOPPED_UPDATE} className="typeset-compact" />
            </TaskNoteBody>
          </TaskProseCard>
        </Section>

        <Section label="Brief">
          <TaskProseCard>
            <TaskNoteBody kind="description">
              <p className="m-0">
                Check both inboxes every morning for interview invites or follow-ups and summarize
                anything that needs a reply.
              </p>
            </TaskNoteBody>
          </TaskProseCard>
        </Section>

        <TaskRule />

        <TaskHistorySection label="History" meta="2">
          <DatedEntries
            label="History"
            entries={[
              { id: "s1", at: "2026-11-07T09:00:00Z", verb: "Stopped", content: "Handshake 403" },
              {
                id: "s2",
                at: "2026-11-06T09:00:00Z",
                verb: "Checked",
                content: "No new replies across 2 inboxes"
              }
            ]}
          />
        </TaskHistorySection>
      </TaskPeekStack>
    </PeekFrame>
  );
}

const CAP_CHOICES = ["500k", "1M", "Unlimited"] as const;

function TokenLimitTaskDemo({ width }: { readonly width: number }): React.JSX.Element {
  const [cap, setCap] = useState<(typeof CAP_CHOICES)[number]>("500k");
  const [resumed, setResumed] = useState(false);
  const [steer, setSteer] = useState("");

  return (
    <PeekFrame
      width={width}
      head={
        <SurfaceHead
          back={<SpaceHeadButton spaceKey="launch-2" name="Launch 2.0" />}
          actions={<PeekActions />}
          onClose={NOOP}
          closeLabel="Close task panel"
        />
      }
      footer={
        <TaskSteerBar
          value={steer}
          onValueChange={setSteer}
          onSend={() => setSteer("")}
          onAttach={NOOP}
          disabled={false}
          busy={false}
        />
      }
    >
      <TaskPeekStack>
        <TaskHero
          title="Audit every broken link across docs and changelog"
          glyph={<TaskStateGlyph state={resumed ? "working" : "stopped"} danger={!resumed} />}
          label={resumed ? "Working" : "Stopped"}
          meta={resumed ? "just now" : "4m ago"}
          action={
            resumed ? (
              <Button size="sm" onClick={() => setResumed(false)}>
                Stop
              </Button>
            ) : undefined
          }
        />

        <TaskCollapseSlot open={!resumed}>
          <TaskNoticeCard
            tone="warn"
            actions={
              <TaskCapChoiceGroup
                choices={CAP_CHOICES.map((option) => (
                  <Button
                    key={option}
                    size="sm"
                    variant="ghost"
                    active={cap === option}
                    onClick={() => setCap(option)}
                  >
                    {option}
                  </Button>
                ))}
                action={
                  <Button size="sm" variant="primary" onClick={() => setResumed(true)}>
                    Continue
                  </Button>
                }
              />
            }
          >
            <p>Paused at the 250k token limit. Raise the limit to keep going.</p>
          </TaskNoticeCard>
        </TaskCollapseSlot>

        <Section label="Latest update">
          <TaskProseCard>
            <TaskNoteBody kind="update">
              <p className="m-0">
                Checked 142 of 190 pages so far. Fixed 11 stale anchors in API guides; 48 pages left
                in release notes.
              </p>
            </TaskNoteBody>
          </TaskProseCard>
        </Section>
      </TaskPeekStack>
    </PeekFrame>
  );
}

function WaitingTaskDemo({ width }: { readonly width: number }): React.JSX.Element {
  const [steer, setSteer] = useState("");

  return (
    <PeekFrame
      width={width}
      head={
        <SurfaceHead
          back={<SpaceHeadButton spaceKey="launch-2" name="Launch 2.0" />}
          actions={<PeekActions />}
          onClose={NOOP}
          closeLabel="Close task panel"
        />
      }
      footer={
        <TaskSteerBar
          value={steer}
          onValueChange={setSteer}
          onSend={() => setSteer("")}
          onAttach={NOOP}
          disabled={false}
          busy={false}
        />
      }
    >
      <TaskPeekStack>
        <TaskHero
          title="Watch App Store review status and post launch note"
          glyph={<TaskStateGlyph state="waiting" />}
          label="Waiting"
          meta="next 9:00 AM"
          action={<Button size="sm">Run now</Button>}
        />

        <TaskProseLine>Checks again tomorrow at 9:00 AM.</TaskProseLine>

        <Section label="Latest update">
          <TaskProseCard>
            <TaskNoteBody kind="update">
              <p className="m-0">
                Build 2.3.0 is still in review. Drafted the changelog post and queued it for
                approval once Apple flips the status to Ready for Sale.
              </p>
            </TaskNoteBody>
          </TaskProseCard>
        </Section>

        <Section label="Brief">
          <TaskProseCard>
            <TaskNoteBody kind="description">
              <p className="m-0">
                Poll App Store Connect every morning. Once approved, ask me before publishing the
                site post and mailing list update.
              </p>
            </TaskNoteBody>
          </TaskProseCard>
        </Section>
      </TaskPeekStack>
    </PeekFrame>
  );
}

function AmbientChromeDemo({ width }: { readonly width: number }): React.JSX.Element {
  return (
    <div className="grid gap-5" style={{ width }}>
      <SurfaceKindContext value="bar">
        <div
          className="surface-peek flex items-center justify-between gap-2 px-3 py-2"
          {...CORNER.shell}
        >
          <span className="text-label font-medium text-ink truncate">Vendor renewals</span>
          <div className="flex items-center gap-1.5">
            <HeadTrigger lead={<StatusMark kind="dot" tone="warn" />}>
              <TriggerText swapKey="1 asking">1 asking</TriggerText>
            </HeadTrigger>
            <HeadTrigger>
              <SpaceName spaceKey="main">Main</SpaceName>
            </HeadTrigger>
          </div>
        </div>

        <div
          className="surface-peek flex items-center justify-between gap-2 px-3 py-2"
          {...CORNER.shell}
        >
          <span className="text-label font-medium text-ink truncate">Job Inbox search</span>
          <div className="flex items-center gap-1.5">
            <HeadTrigger active lead={<StatusMark kind="dot" tone="accent" />}>
              <TriggerText swapKey="1 Task">1 Task</TriggerText>
            </HeadTrigger>
            <HeadTrigger>
              <SpaceName spaceKey="job-applications">Job Applications</SpaceName>
            </HeadTrigger>
          </div>
        </div>
      </SurfaceKindContext>

      <PeekFrame
        width={width}
        head={<SurfaceHead title="Tasks" onClose={NOOP} closeLabel="Close Space panel" />}
      >
        <SectionGroup>
          <Section label="Active" meta="2">
            <Card kind="rows">
              <ListRow
                lead={<TaskStateGlyph state="needs_you" />}
                label="Draft Q1 vendor renewal replies"
                detail="Needs you · 6m"
                end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                onClick={NOOP}
              />
              <ListRow
                lead={<TaskStateGlyph state="working" />}
                label="Test and finish the Job Inbox search redesign"
                detail="Working · 1m"
                end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                onClick={NOOP}
              />
            </Card>
          </Section>
          <Section label="Waiting" meta="1">
            <Card kind="rows">
              <ListRow
                lead={<TaskStateGlyph state="waiting" />}
                label="Watch App Store review status"
                detail="Tomorrow 9:00 AM"
                end={{ kind: "chevron", node: <ChevronRight size={ICON.SM} aria-hidden /> }}
                onClick={NOOP}
              />
            </Card>
          </Section>
          <Section label="Skeleton">
            <TaskSkeletonBody title={undefined} />
          </Section>
        </SectionGroup>
      </PeekFrame>
    </div>
  );
}

export const TASKS_SCENE: PlaygroundScene = {
  id: "tasks",
  label: "Tasks",
  frames: [
    {
      id: "working",
      label: "Working + Activity",
      caption: "Click 9 steps › to open Activity · type a note below",
      render: (width) => <WorkingTaskDemo width={width} />
    },
    {
      id: "needs-you",
      label: "Needs you",
      caption: "Interactive approval + question cards",
      render: (width) => <NeedsYouTaskDemo width={width} />
    },
    {
      id: "stopped",
      label: "Stopped",
      caption: "Error notice + latest update markdown",
      render: (width) => <StoppedTaskDemo width={width} />
    },
    {
      id: "token-limit",
      label: "Token limit",
      caption: "Interactive token cap selector",
      render: (width) => <TokenLimitTaskDemo width={width} />
    },
    {
      id: "waiting",
      label: "Waiting",
      caption: "Scheduled follow-up state",
      render: (width) => <WaitingTaskDemo width={width} />
    },
    {
      id: "chrome",
      label: "Header & List",
      caption: "Ambient header pills, Space Tasks list & skeleton",
      render: (width) => <AmbientChromeDemo width={width} />
    }
  ]
};
