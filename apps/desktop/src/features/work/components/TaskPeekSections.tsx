import "@/components/layout/content-layout.css";
import type { ReactNode, RefObject } from "react";
import { CONTENT_LINE, ListRow } from "@/components/ui/ListRow";
import { criteriaOf } from "@/domain/task/criteria";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { CheckboxRow } from "@/components/layout/CheckboxRows";
import { Input } from "@/components/ui/Input";
import { type TaskMeaning, TASK_MEANING_KIND } from "@/domain/task/taskTruth";
import type { MenuEntry } from "@/lib/menu/model";
import { compactCount } from "@arden-hq/std/count";
import { TASK_TOKEN_CAP_CHOICES } from "@/domain/run/tokenCaps";
import type {
  SpaceTask,
  SpaceTaskEvidence,
  SpaceTaskState,
  SpaceWorkPage
} from "@arden-hq/protocol/spaces/work";
import { BLUR } from "@/lib/motion/tokens";
import type { useSessionLiveStatus } from "@/hooks/useSessionLiveStatus";
import {
  Briefcase,
  Calendar,
  ChevronRight,
  Clock,
  History,
  MessageSquare,
  Sparkles
} from "@/components/icons";
import { Markdown } from "@/components/ui/Markdown";
import { WikiLinks } from "@/components/domain/WikiLinks";
import { StepGlyph } from "@/components/domain/ActivityRows";
import { StepsRing } from "@/components/ui/StepsRing";
import { ICON } from "@/lib/theme/icons";
import { navigateToTaskHome } from "@/actions/navigation";
import { formatRelativePastAgo } from "@/lib/format/format";
import { BlurSwap } from "@/components/ui/BlurSwap";
import type { TaskNote } from "@/features/work/lib/taskNote";
import type { StepIconKey } from "@arden-hq/protocol/views";
import { taskFactWords } from "@/features/work/components/taskPeekText";
import { Section } from "@/components/layout/Layout";
import { FactChip, FactChips } from "@/components/ui/FactList";
import { TaskAgentsChip } from "@/features/work/components/TaskAgentsChip";
import {
  SPACE_TASK_CAPTURE_BASIS,
  SPACE_TASK_CONTRACT_LINE_KIND,
  SPACE_TASK_EVIDENCE_KIND,
  SPACE_TASK_OWNER,
  SPACE_TASK_STATUS
} from "@/lib/protocolValues/spaces";

type TaskRun = SpaceWorkPage["runs"][number];

export function taskFacts({
  item,
  home,
  run,
  runs,
  next,
  note,
  stepsDone,
  openRun,
  openSteps,
  openCriteria
}: {
  item: SpaceTask;
  home: string | null;
  run: TaskRun | undefined;
  runs: number;
  next: string | null;
  note: TaskNote;
  stepsDone: number;
  openRun: () => void;
  openSteps: () => void;
  openCriteria: () => void;
}): ReactNode {
  const criteria = criteriaOf(item.contract);
  const met = criteria.filter((line) => line.met !== null).length;
  return (
    <FactChips className={`task-peek__facts ${CONTENT_LINE}`} aria-label="Task facts">
      {home !== null && (
        <FactChip onClick={() => void navigateToTaskHome(item)}>
          {item.space_id === null ? (
            <MessageSquare size={ICON.SM} aria-hidden />
          ) : (
            <Briefcase size={ICON.SM} aria-hidden />
          )}
          {home}
        </FactChip>
      )}
      <FactChip>
        <Calendar size={ICON.SM} aria-hidden />
        {taskFactWords.created(item.created_at)}
      </FactChip>
      {runs > 0 && run && (
        <FactChip
          detail={run.ended_at ? `Last run ${formatRelativePastAgo(run.ended_at)}` : undefined}
          onClick={openRun}
        >
          <History size={ICON.SM} aria-hidden />
          {taskFactWords.runs(runs)}
        </FactChip>
      )}
      {run && <TaskAgentsChip sessionId={run.session_id} />}
      {next && (
        <FactChip>
          <Clock size={ICON.SM} aria-hidden />
          {taskFactWords.next(next)}
        </FactChip>
      )}
      {item.status === SPACE_TASK_STATUS.deferred && (
        <FactChip>
          <Clock size={ICON.SM} aria-hidden />
          {taskFactWords.wakes(item.next_attempt_at)}
        </FactChip>
      )}
      {item.capture.basis === SPACE_TASK_CAPTURE_BASIS.inferred && (
        <FactChip detail={item.capture.reason ?? undefined}>
          <Sparkles size={ICON.SM} aria-hidden />
          {taskFactWords.suggested}
        </FactChip>
      )}
      {note.steps.length > 0 && (
        <FactChip onClick={openSteps}>
          <StepsRing done={stepsDone} total={note.steps.length} />
          {taskFactWords.steps(stepsDone, note.steps.length)}
        </FactChip>
      )}
      {criteria.length > 0 && (
        <FactChip onClick={openCriteria}>
          <StepsRing done={met} total={criteria.length} />
          {taskFactWords.criteria(met, criteria.length)}
        </FactChip>
      )}
    </FactChips>
  );
}

function evidenceLink(itemId: string, evidence: SpaceTaskEvidence): string | null {
  switch (evidence.kind) {
    case SPACE_TASK_EVIDENCE_KIND.attachment:
      return `[${linkLabel(evidence.name)}](arden:task/${encodeURIComponent(itemId)}/file/${evidence.attachment_id})`;
    case SPACE_TASK_EVIDENCE_KIND.url:
      return `[${linkLabel(hostOf(evidence.url))}](<${evidence.url}>)`;
    case SPACE_TASK_EVIDENCE_KIND.file:
      return `[${linkLabel(evidence.path.split("/").at(-1) ?? evidence.path)}](<${evidence.path}>)`;
    case SPACE_TASK_EVIDENCE_KIND.toolCall:
      return null;
  }
}

const linkLabel = (text: string) => text.replace(/[[\]]/g, "");

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function taskRecord(item: SpaceTask): { text: string; at: string } | null {
  if (item.state === null || item.status === SPACE_TASK_STATUS.done) return null;
  const text = taskStateMarkdown(item.state);
  return text === "" ? null : { text, at: item.state.written_at };
}

function taskStateMarkdown(state: SpaceTaskState): string {
  const sections: [string, readonly string[]][] = [
    ["Done", state.done],
    ["In progress", state.in_progress.map((job) => job.what)],
    ["Decided", state.decided],
    ["Rejected", state.rejected.map((option) => `${option.option}: ${option.why}`)]
  ];
  return sections
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => `#### ${title}\n\n${lines.map((line) => `- ${line}`).join("\n")}`)
    .join("\n\n");
}

export function taskLiveLine({
  progress,
  progressIcon,
  openRun
}: {
  progress: ReturnType<typeof useSessionLiveStatus>;
  progressIcon: StepIconKey | null;
  openRun: () => void;
}): ReactNode {
  return (
    <div className={`task-peek__live-slot ${CONTENT_LINE}`}>
      <ListRow
        as="button"
        hang
        aria-label={progress.line === null ? "Open the run in Chat" : undefined}
        aria-description="Open the run in Chat"
        tooltip="Open the run in Chat"
        onClick={openRun}
        lead={
          <BlurSwap swapKey={progressIcon ?? "none"} variant="roll" blur={BLUR.iconSwap}>
            {progressIcon ? <StepGlyph iconKey={progressIcon} errored={false} /> : null}
          </BlurSwap>
        }
        label={
          progress.line !== null && (
            <BlurSwap swapKey={progress.line} className="max-w-full">
              <span className="truncate dp-running-text">
                {progress.line}
                {progress.stale && (
                  <>
                    {" "}
                    <small>Updating…</small>
                  </>
                )}
              </span>
            </BlurSwap>
          )
        }
        end={{ kind: "chevron", node: <ChevronRight aria-hidden size={ICON.SM} /> }}
      />
    </div>
  );
}

export function taskNoteSection({
  item,
  note,
  stepsDone,
  stepsRef,
  criteriaRef,
  locked,
  onToggleStep
}: {
  item: SpaceTask;
  note: TaskNote;
  stepsDone: number;
  stepsRef: RefObject<HTMLDivElement | null>;
  criteriaRef: RefObject<HTMLDivElement | null>;
  locked: boolean;
  onToggleStep: (index: number, checked: boolean) => void;
}): ReactNode {
  const criteria = criteriaOf(item.contract);
  const met = criteria.filter((line) => line.met !== null).length;
  const rules = item.contract.flatMap((line) =>
    line.kind === SPACE_TASK_CONTRACT_LINE_KIND.rule ? [line.text] : []
  );
  return (
    <section
      className="task-peek__objective task-peek__note"
      data-content-layout="task-description"
    >
      {note.description && (
        <WikiLinks>
          <Markdown content={note.description} className="typeset-compact" />
        </WikiLinks>
      )}
      {note.steps.length > 0 && (
        <div className="task-peek__steps" ref={stepsRef}>
          <h4>
            {note.stepsHeading ?? "Steps"}{" "}
            <small>
              {stepsDone} of {note.steps.length} done
            </small>
          </h4>
          <ul>
            {note.steps.map((step) => (
              <li key={step.index} data-done={step.done ? "true" : undefined}>
                <CheckboxRow
                  checkbox={
                    <Checkbox
                      data-task-index={step.index}
                      checked={step.done}
                      disabled={locked}
                      onChange={(checked) => onToggleStep(step.index, checked)}
                    />
                  }
                  label={
                    <div className="task-peek__step-text">
                      <WikiLinks>
                        <Markdown content={step.text} className="typeset-compact" />
                      </WikiLinks>
                    </div>
                  }
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      {note.more && (
        <WikiLinks>
          <Markdown content={note.more} className="typeset-compact" />
        </WikiLinks>
      )}
      {criteria.length > 0 && (
        <div className="task-peek__steps" ref={criteriaRef}>
          <h4>
            Done when{" "}
            <small>
              {met} of {criteria.length} met
            </small>
          </h4>
          <ul>
            {criteria.map((line) => {
              const link = line.met === null ? null : evidenceLink(item.item_id, line.met.evidence);
              return (
                <li key={line.line_id} data-done={line.met !== null ? "true" : undefined}>
                  <CheckboxRow
                    checkbox={<Checkbox checked={line.met !== null} readOnly />}
                    label={
                      <div className="task-peek__step-text">
                        <WikiLinks>
                          <Markdown
                            content={link === null ? line.text : `${line.text} ${link}`}
                            className="typeset-compact"
                          />
                        </WikiLinks>
                      </div>
                    }
                  />
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {rules.length > 0 && (
        <WikiLinks>
          <Markdown
            content={`#### Rules\n\n${rules.map((rule) => `- ${rule}`).join("\n")}`}
            className="typeset-compact"
          />
        </WikiLinks>
      )}
      {!note.description &&
        note.steps.length === 0 &&
        !note.more &&
        criteria.length === 0 &&
        rules.length === 0 && <p className="task-peek__muted">This Task has no description yet.</p>}
    </section>
  );
}

export function taskTokenCapChoices({
  cap,
  locked,
  setCap
}: {
  cap: number | null;
  locked: boolean;
  setCap: (cap: number | null) => void;
}): MenuEntry[] {
  return [
    {
      id: "none",
      label: "No cap",
      checked: cap === null,
      disabled: locked,
      run: () => setCap(null)
    },
    ...TASK_TOKEN_CAP_CHOICES.map((count) => ({
      id: String(count),
      label: compactCount(count),
      checked: cap === count,
      disabled: locked,
      run: () => setCap(count)
    }))
  ];
}

export function recordNextMeaning(item: SpaceTask, lifecycle: TaskMeaning): TaskMeaning {
  const next = item.status === SPACE_TASK_STATUS.open ? item.state?.next[0] : undefined;
  if (
    next === undefined ||
    lifecycle.kind === TASK_MEANING_KIND.actionable ||
    item.owner !== SPACE_TASK_OWNER.worker
  )
    return lifecycle;
  return { ...lifecycle, actor: "Arden", action: /[.!?]$/.test(next) ? next : `${next}.` };
}

export function taskLatestUpdate({
  title,
  at,
  copied,
  onCopy,
  body
}: {
  title: string;
  at: string;
  copied: boolean;
  onCopy: () => void;
  body: ReactNode;
}): ReactNode {
  return (
    <Section
      label={title}
      meta={formatRelativePastAgo(at)}
      fold
      end={{
        kind: "text",
        node: (
          <Button textRole="metadata" onClick={onCopy}>
            {copied ? "Copied" : "Copy"}
          </Button>
        )
      }}
    >
      {body}
    </Section>
  );
}

export function taskWakeForm({
  wakeDate,
  setWakeDate,
  hasDate,
  locked,
  invalid,
  save,
  remove
}: {
  wakeDate: string;
  setWakeDate: (value: string) => void;
  hasDate: boolean;
  locked: boolean;
  invalid: () => void;
  save: (timestamp: number) => void;
  remove: () => void;
}): ReactNode {
  return (
    <form
      className="task-peek__wake"
      onSubmit={(event) => {
        event.preventDefault();
        const timestamp = new Date(wakeDate).getTime();
        if (Number.isFinite(timestamp) && timestamp > Date.now()) save(timestamp);
        else invalid();
      }}
    >
      <label>
        <span className="sr-only">Wake date</span>
        <Input
          type="datetime-local"
          value={wakeDate}
          required
          disabled={locked}
          onChange={(event) => setWakeDate(event.target.value)}
        />
      </label>
      <Button type="submit" size="sm" variant="secondary" disabled={locked}>
        Save date
      </Button>
      {hasDate && (
        <Button size="sm" variant="ghost" disabled={locked} onClick={remove}>
          Remove date
        </Button>
      )}
    </form>
  );
}
