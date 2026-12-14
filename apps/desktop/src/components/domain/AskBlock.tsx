import { Meter, MeterField } from "@/components/ui/Meter";
import { useMutationState } from "@/hooks/useMutationState";
import { Input } from "@/components/ui/Input";
import "@/components/ui/work-rows.css";
import { ENTER_KEY, ESCAPE_KEY } from "@/lib/shell/shortcuts";
import { useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import {
  QUESTION_PART,
  QUESTION_TEXT,
  QUESTION_TIMER_FALLBACK,
  RUN_QUESTION_ANSWER as RUN_QUESTION_ANSWER_KIND,
  RUN_QUESTION_CONTINUATION as RUN_QUESTION_CONTINUATION_KIND,
  RUN_QUESTION_STATUS,
  RUN_QUESTION_TIMER_STATUS,
  RUN_TASK_BINDING,
  type RunQuestion as Question
} from "@arden-hq/protocol/runs";
import type { SpaceTask } from "@/api/spaces";
import { formatMessageTime, formatPastInWords } from "@/lib/format/format";
import { resolveQuestion } from "@/actions/questions";
import { navigateToRun } from "@/actions/navigation";
import {
  answerInComposer,
  scopeOwned,
  setQuestionDraft,
  useQuestionStore
} from "@/stores/questions";
import { openTaskPeek } from "@/stores/tasks";
import { DestinationLink } from "@/components/domain/DestinationLink";
import { taskTitle } from "@/domain/task/title";
import { Markdown } from "@/components/ui/Markdown";
import { Button } from "@/components/ui/Button";
import { ContextMenuItem, MenuFieldRow } from "@/components/ui/MenuItem";
import { Check, Clock } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import {
  continuationText,
  pickedAnswer,
  questionAnswerFailureMessage,
  questionDetailText,
  resolutionOf,
  timerOf
} from "@/domain/run/runQuestion";
import { AskPart, AskShell, type AskHead } from "@/components/ui/AskShell";
import { CardFoot } from "@/components/ui/CardParts";
import { FocusAsk } from "@/components/domain/FocusAsk";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { questionContext } from "@/domain/run/questionContext";
import { answerText, continuityRecordKey, OFFER_CLOSE } from "@/components/domain/askAnswers";
import { InlineError } from "@/components/ui/InlineError";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";

const CONTINUATION_IS_NEWS_MS = 10 * 60_000;
const COUNTDOWN_SHOW_SECONDS = 60;
const STATUS_CLASS =
  "flex-none text-[length:var(--text-body)] leading-[var(--leading-reading)] [&_svg]:flex-none";
const RUN_CLASS =
  "text-ink-soft type-[inherit] font-medium cursor-default hover:text-ink hover:underline hover:decoration-line-strong hover:underline-offset-[3px] focus-visible:outline-none focus-visible:shadow-[var(--focus-ring)] focus-visible:rounded-hair";

type OtherRow =
  | { kind: "field"; filled: boolean; field: ReactNode }
  | { kind: "button"; open: boolean; onOpen: () => void }
  | null;

const digitKey = (n: number): string | undefined => (n > 9 ? undefined : String(n));

const SKIP_LABEL = "Skip";
const OTHER_TARGET = "other";

type Answer = Parameters<typeof resolveQuestion>[1];

export type OptionKeys = ComponentType<{
  questionId: string;
  answer: (event: KeyboardEvent) => "absent" | "ready";
  fire: (event: KeyboardEvent) => void;
}>;

export function AskBlock({
  question: supplied,
  task,
  mutable,
  source,
  head = true,
  continuity = false,
  offer = false,
  composer,
  trail,
  optionKeys: Keys
}: {
  question: Question;
  task: SpaceTask | null;
  mutable: boolean;
  source?: ReactNode;
  head?: boolean;
  continuity?: boolean;
  offer?: boolean;
  composer?: string;
  trail?: ReactNode;
  optionKeys?: OptionKeys | undefined;
}): React.JSX.Element {
  const cached = useQuestionStore((state) => state.records.get(supplied.question_id));
  const question = scopeOwned(cached, supplied);
  const context = useMemo(
    () => questionContext(questionDetailText(question.content.detail)),
    [question.content.detail]
  );
  const timer = timerOf(question);
  const timed =
    question.status === RUN_QUESTION_STATUS.open &&
    timer?.status === RUN_QUESTION_TIMER_STATUS.pending;
  const continuing =
    question.status === RUN_QUESTION_STATUS.open &&
    timer?.status === RUN_QUESTION_TIMER_STATUS.elapsed;
  const now = useTimeTicker(timed ? 1000 : null);
  const remaining =
    timer === undefined
      ? 0
      : Math.min(
          timer.seconds,
          Math.max(0, Math.ceil((Date.parse(timer.expires_at) - now) / 1000))
        );
  const countdownVisible = timed && remaining <= COUNTDOWN_SHOW_SECONDS;
  const countdown = `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")}`;
  const busy = useQuestionStore((state) => state.busy.has(question.question_id));
  const draft = useQuestionStore((state) => state.drafts.get(question.question_id) ?? "");
  const [editing, setEditing] = useState(
    composer === undefined && (question.content.choices.length === 0 || draft.length > 0)
  );
  const answering = useQuestionStore(
    (state) =>
      composer !== undefined &&
      state.answering?.sessionId === composer &&
      state.answering.questionId === question.question_id
  );
  const { error, run } = useMutationState();
  const otherInput = useRef<HTMLInputElement>(null);
  const heldTimer = useRef<string | null>(null);
  const [holdingTimer, setHoldingTimer] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const record = continuityRecordKey(question, continuity);
  const proposal =
    question.contract_proposal.kind === QUESTION_PART.present
      ? question.contract_proposal
      : undefined;
  const named =
    task ?? (proposal === undefined ? null : { item_id: proposal.item_id, text: proposal.task });
  const taskId =
    task?.item_id ??
    (question.context.task.kind === RUN_TASK_BINDING.task
      ? question.context.task.item_id
      : undefined);
  const onTask = taskId !== undefined;
  const offering = question.permission_offer.kind === QUESTION_PART.present;
  const holds = onTask && !offering && proposal === undefined;
  let closeLabel = holds ? "Keep on hold" : SKIP_LABEL;
  if (offering) closeLabel = OFFER_CLOSE;
  const choices = question.content.choices.filter(
    (choice) =>
      closeLabel !== SKIP_LABEL || choice.label.trim().toLowerCase() !== SKIP_LABEL.toLowerCase()
  );

  const taskSource = named ? (
    <DestinationLink destinationRef={{ kind: "task", item_id: named.item_id }}>
      {taskTitle(named.text)}
    </DestinationLink>
  ) : (
    source
  );
  const headFor = (when: ReactNode): AskHead | null =>
    head && !offer ? { source: taskSource, when, trail } : null;
  if (question.focus_choice.kind === QUESTION_PART.present) {
    return <FocusAsk question={question} mutable={mutable} head={headFor} record={record} />;
  }
  const actionable = mutable && question.status === RUN_QUESTION_STATUS.open;
  const explained = choices.some((choice) => questionDetailText(choice.detail) !== null);
  const multiple = question.content.multiple === true && choices.length > 0;
  const submit = async (answer: Answer) => {
    await run(
      async () => {
        await resolveQuestion(question, answer);
      },
      (error) =>
        questionAnswerFailureMessage(
          answer,
          reportActionFailure("answer question", error, {
            context: { questionId: question.question_id },
            refused: "It may already be answered; reload the question to see where it stands."
          })
        )
    );
  };
  const holdTimer = () => {
    if (!timed || !actionable || busy || heldTimer.current === question.question_id) return;
    heldTimer.current = question.question_id;
    setHoldingTimer(true);
    void submit({ kind: "wait" }).finally(() => {
      setHoldingTimer(false);
    });
  };
  const togglePick = (choiceId: string) => {
    holdTimer();
    const next = new Set(picked);
    if (!next.delete(choiceId)) next.add(choiceId);
    setPicked(next);
    if (answering && composer !== undefined)
      answerInComposer({ sessionId: composer, questionId: question.question_id, picked: next });
  };
  const writeAnswer = () => {
    holdTimer();
    if (composer === undefined) {
      setEditing(true);
      return;
    }
    answerInComposer(
      answering ? null : { sessionId: composer, questionId: question.question_id, picked }
    );
    if (!answering) document.getElementById("message-input")?.focus({ preventScroll: true });
  };
  const inlineOther = composer === undefined && (explained || multiple);
  const words = editing || inlineOther ? draft : undefined;
  const sendPicked = () => {
    const answer = pickedAnswer(question, picked, words);
    if (answer !== undefined && actionable && !busy) void submit(answer);
  };
  if (question.status === RUN_QUESTION_STATUS.resolved) {
    const status = offer ? null : continuationStatus(question);
    return (
      <AskShell
        state="resolved"
        reading={`resolved:${status?.key ?? "none"}`}
        head={headFor(
          resolutionOf(question) ? (
            <>Answered {formatMessageTime(Date.parse(resolutionOf(question)?.resolved_at ?? ""))}</>
          ) : (
            "Answered"
          )
        )}
        heading={question.content.prompt}
        status={status?.line ?? null}
        questionId={question.question_id}
        record={record}
      >
        <AskPart kind="answer">
          <p className="my-0 text-ink-soft type-chat-detail [overflow-wrap:anywhere]">
            {answerText(question)}
          </p>
        </AskPart>
      </AskShell>
    );
  }

  if (question.status !== RUN_QUESTION_STATUS.open) {
    const paused = question.status === RUN_QUESTION_STATUS.suspended;
    return (
      <AskShell
        state="resolved"
        reading={question.status}
        head={headFor(`Asked ${formatPastInWords(question.created_at)}`)}
        heading={question.content.prompt}
        status={
          <p
            className="flex-none text-[length:var(--text-body)] leading-[var(--leading-reading)] [&_svg]:flex-none"
            role="status"
          >
            {paused ? "Paused while this Task is deferred." : "This question is no longer active."}
          </p>
        }
        questionId={question.question_id}
        record={record}
      />
    );
  }

  const listed = explained || multiple;
  const writes = !offering;
  const freeEnabled = actionable && !busy;
  const submitFree = () => {
    if (multiple) sendPicked();
    else if (draft.trim() && freeEnabled) void submit({ kind: "text", text: draft.trim() });
  };
  const freeField = (onCancel: (() => void) | null) => (
    <Input
      className="h-[var(--control-size-sm)] min-h-[var(--control-size-sm)]"
      value={draft}
      placeholder="Write your answer"
      aria-label="Your answer"
      disabled={!freeEnabled}
      autoFocus
      onChange={(event) => {
        holdTimer();
        setQuestionDraft(question.question_id, event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || onCancel === null) return;
        event.preventDefault();
        onCancel();
      }}
    />
  );
  const closeButton = (
    <Button
      size="sm"
      variant="quiet"
      disabled={!freeEnabled}
      onClick={() => void submit(holds ? { kind: "hold" } : { kind: "dismiss" })}
    >
      {closeLabel}
    </Button>
  );
  const closeActions = holds ? (
    <>
      <Button
        size="sm"
        variant="quiet"
        disabled={!freeEnabled}
        onClick={() => void submit({ kind: "cancel" })}
      >
        Cancel Task
      </Button>
      {closeButton}
    </>
  ) : (
    closeButton
  );
  const cancelEditing = choices.length > 0 ? () => setEditing(false) : null;
  const openHead = headFor(`Asked ${formatPastInWords(question.created_at)}`);
  const detailActions = context.actions ? (
    <Markdown
      content={context.actions}
      className="flex flex-wrap gap-1.5 [&>p]:contents [&_span.markdown-link-action]:shadow-none [&_span.markdown-link-action]:bg-[var(--well)] [&_span.markdown-link-action]:text-muted [&_span.markdown-link-action]:cursor-default [&_span.markdown-link-action:hover]:bg-[var(--well)] [&_span.markdown-link-action:active]:transform-none"
      standaloneLinkActions
    />
  ) : null;
  const openTaskAction =
    !context.actions &&
    task === null &&
    taskId !== undefined &&
    questionDetailText(question.content.detail) === null &&
    !offering ? (
      <Button size="sm" onClick={() => openTaskPeek(taskId)}>
        Open task
      </Button>
    ) : null;

  const otherField = (
    <form
      className="flex flex-1 min-w-0 items-center min-h-[var(--control-size-sm)] gap-2 text-[length:var(--text-body)] leading-[var(--leading-reading)] cursor-text"
      data-escape-scope
      onSubmit={(event) => {
        event.preventDefault();
        submitFree();
      }}
    >
      <input
        ref={otherInput}
        className="flex-1 min-w-0 h-[1lh] p-0 border-0 outline-none bg-transparent text-ink type-[inherit] leading-[inherit] placeholder:text-placeholder"
        value={draft}
        placeholder="Something else…"
        aria-label="Something else"
        disabled={!freeEnabled}
        onChange={(event) => {
          holdTimer();
          setQuestionDraft(question.question_id, event.target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
      {!multiple && (
        <Button
          type="submit"
          size="sm"
          variant="ghost"
          className={draft.trim() ? undefined : "opacity-0 pointer-events-none"}
          data-hidden={draft.trim() ? undefined : ""}
          disabled={!freeEnabled || !draft.trim()}
        >
          Send
        </Button>
      )}
    </form>
  );
  let other: OtherRow = null;
  if (writes)
    other = inlineOther
      ? { kind: "field", filled: draft.trim() !== "", field: otherField }
      : { kind: "button", open: answering, onOpen: writeAnswer };
  const choiceCount = choices.length;
  const digitTarget = (event: KeyboardEvent): string | typeof OTHER_TARGET | undefined => {
    const n = Number(event.key);
    if (!freeEnabled || editing) return undefined;
    if (n >= 1 && n <= choiceCount) return choices[n - 1]?.id;
    return n === choiceCount + 1 && other !== null && choiceCount > 0 ? OTHER_TARGET : undefined;
  };
  const pickByDigit = (event: KeyboardEvent) => {
    const target = digitTarget(event);
    if (target === undefined) return;
    if (target === OTHER_TARGET) {
      if (other?.kind === "field") otherInput.current?.focus();
      else writeAnswer();
    } else if (multiple) togglePick(target);
    else void submit({ kind: "choice", choice_id: target });
  };

  let openStatus: ReactNode = null;
  if (error) openStatus = <InlineError>{error}</InlineError>;
  else if (continuing)
    openStatus = (
      <p className={`${STATUS_CLASS} text-muted`} role="status">
        Continuing without your answer.
      </p>
    );

  return (
    <AskShell
      state="open"
      reading="open"
      head={
        openHead && {
          ...openHead,
          trail: (
            <>
              {openHead.trail}
              {countdownVisible && (
                <time className="flex-none text-muted type-meta tabular-nums">{countdown}</time>
              )}
              {countdownVisible && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!freeEnabled || holdingTimer}
                  onClick={holdTimer}
                >
                  Wait for me
                </Button>
              )}
            </>
          )
        }
      }
      heading={question.content.prompt}
      status={openStatus}
      questionId={question.question_id}
      record={record}
      footer={
        <>
          {listed && (
            <CardFoot end={closeActions}>
              {openTaskAction}
              {multiple && !answering && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!freeEnabled || (picked.size === 0 && !words?.trim())}
                  onClick={sendPicked}
                >
                  Send
                </Button>
              )}
            </CardFoot>
          )}
          {!listed && !editing && (
            <CardFoot end={closeActions}>
              {openTaskAction}
              {choices.map((choice, index) => (
                <Button
                  key={choice.id}
                  size="sm"
                  variant="secondary"
                  disabled={!freeEnabled}
                  {...(Keys !== undefined && index < 9 ? { shortcut: String(index + 1) } : {})}
                  onClick={() => void submit({ kind: "choice", choice_id: choice.id })}
                >
                  {choice.label}
                </Button>
              ))}
              {writes && (
                <Button
                  size="sm"
                  variant={choices.length > 0 ? "quiet" : "secondary"}
                  disabled={!freeEnabled}
                  {...(Keys !== undefined && freeEnabled && choiceCount > 0 && choiceCount < 9
                    ? { shortcut: String(choiceCount + 1) }
                    : {})}
                  active={answering}
                  aria-pressed={composer === undefined ? undefined : answering}
                  onClick={writeAnswer}
                >
                  Reply
                </Button>
              )}
            </CardFoot>
          )}
          {!listed && editing && (
            <CardFoot
              onSubmit={(event) => {
                event.preventDefault();
                submitFree();
              }}
            >
              {openTaskAction}
              {freeField(cancelEditing)}
              <Button
                type="submit"
                size="sm"
                variant="primary"
                {...(freeEnabled && draft.trim() ? { shortcut: ENTER_KEY } : {})}
                disabled={!freeEnabled || !draft.trim()}
              >
                Send
              </Button>
              {cancelEditing !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="quiet"
                  shortcut={ESCAPE_KEY}
                  onClick={cancelEditing}
                >
                  Cancel
                </Button>
              )}
              {closeActions}
            </CardFoot>
          )}
        </>
      }
    >
      {Keys !== undefined && (
        <Keys
          questionId={question.question_id}
          answer={(event) => (digitTarget(event) === undefined ? "absent" : "ready")}
          fire={pickByDigit}
        />
      )}
      {(context.body || detailActions) && (
        <AskPart kind="detail">
          {context.body && (
            <div
              className="[--typeset-size:var(--text-body)] [--typeset-leading:var(--leading-reading)] [--typeset-ink:var(--muted)] my-0 max-w-[64ch] text-muted type-chat-detail [text-wrap:pretty] line-clamp-2"
              title={inlineLabel(context.body)}
            >
              <Markdown content={context.body} className="typeset-compact" />
            </div>
          )}
          {detailActions && (
            <div className={context.body ? "mt-2 pb-0.5" : "pb-0.5"}>{detailActions}</div>
          )}
        </AskPart>
      )}
      {countdownVisible && timer !== undefined && (
        <AskPart kind="timer">
          <div className="ask-block__timer relative">
            <MeterField readout={openHead === null ? countdown : undefined}>
              <Meter
                value={Math.min(remaining, Math.min(timer.seconds, COUNTDOWN_SHOW_SECONDS))}
                max={Math.min(timer.seconds, COUNTDOWN_SHOW_SECONDS)}
                tone="ink"
                role="meter"
                label={
                  timer.fallback.kind === QUESTION_TIMER_FALLBACK.choice
                    ? "Time remaining before the first choice is used"
                    : "Time remaining before Arden continues without your answer"
                }
              />
            </MeterField>
          </div>
        </AskPart>
      )}
      {listed && (
        <AskPart kind="choices">
          <ChoiceRows
            question={question}
            choices={choices}
            disabled={!freeEnabled}
            picked={multiple ? picked : undefined}
            onPick={
              multiple
                ? togglePick
                : (choiceId) => void submit({ kind: "choice", choice_id: choiceId })
            }
            other={other}
            numbered={Keys !== undefined}
          />
        </AskPart>
      )}
    </AskShell>
  );
}

function ChoiceRows({
  question,
  choices,
  disabled,
  picked,
  onPick,
  other,
  numbered
}: {
  question: Question;
  choices: Question["content"]["choices"];
  disabled: boolean;
  picked?: ReadonlySet<string> | undefined;
  onPick: (choiceId: string) => void;
  other: OtherRow;
  numbered: boolean;
}) {
  const role = picked === undefined ? "radio" : "checkbox";
  const mark = (checked: boolean) =>
    picked === undefined ? undefined : (
      <span
        className="mt-[calc((1lh-var(--select-mark-size))/2)] inline-grid place-items-center size-[var(--select-mark-size)] flex-none rounded-full text-transparent shadow-[inset_0_0_0_var(--select-mark-ring)_var(--control-edge)] transition-[background,box-shadow,color,transform] duration-[var(--motion-snap)] ease-[var(--smooth-out)] hover:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] group-hover/choice:group-enabled/choice:not-data-[checked]:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink-soft)] active:scale-[var(--press-scale)] data-[checked=true]:text-paper data-[checked=true]:bg-ink data-[checked=true]:shadow-[inset_0_0_0_var(--select-mark-ring)_var(--ink)]"
        aria-hidden
        data-checked={checked ? "true" : undefined}
      >
        <Check size={ICON.XS} />
      </span>
    );
  return (
    <div
      className="ask-block__choices grid gap-0.5 [--hang-start:var(--space-2)] [--hang-end:var(--space-2)]"
      role={picked === undefined ? "radiogroup" : "group"}
      aria-label={question.content.prompt}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(`[role=${role}]`)];
        const at = rows.findIndex((row) => row === event.target);
        if (at < 0) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        rows[(at + step + rows.length) % rows.length]?.focus();
      }}
    >
      {choices.map((choice, index) => (
        <ContextMenuItem
          key={choice.id}
          role={role}
          aria-checked={picked?.has(choice.id) ?? false}
          tabIndex={index === 0 ? 0 : -1}
          rich
          className="ask-block__choice group/choice"
          disabled={disabled}
          leading={mark(picked?.has(choice.id) ?? false)}
          shortcut={numbered ? digitKey(index + 1) : undefined}
          aria-keyshortcuts={numbered && index < 9 ? String(index + 1) : undefined}
          onClick={() => onPick(choice.id)}
        >
          <span className="grid flex-1 min-w-0 gap-0.5">
            <span className="text-[length:var(--text-body)] leading-[var(--leading-reading)]">
              {choice.label}
            </span>
            {choice.detail.kind === QUESTION_TEXT.given && (
              <span className="text-muted text-[length:var(--text-body)] leading-[var(--leading-reading)] [text-wrap:pretty]">
                {choice.detail.text}
              </span>
            )}
          </span>
        </ContextMenuItem>
      ))}
      {other !== null &&
        (other.kind === "field" ? (
          <MenuFieldRow
            className="ask-block__choice group/choice"
            leading={picked !== undefined ? mark(other.filled) : undefined}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
          >
            {other.field}
          </MenuFieldRow>
        ) : (
          <ContextMenuItem
            role={role}
            aria-checked={other.open}
            tabIndex={-1}
            rich
            className="ask-block__choice group/choice"
            disabled={disabled}
            leading={mark(other.open)}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
            aria-keyshortcuts={
              numbered && choices.length < 9 ? String(choices.length + 1) : undefined
            }
            onClick={other.onOpen}
          >
            <span className="grid flex-1 min-w-0 gap-0.5">
              <span className="text-muted text-[length:var(--text-body)] leading-[var(--leading-reading)]">
                Something else…
              </span>
            </span>
          </ContextMenuItem>
        ))}
    </div>
  );
}

function continuationStatus(question: Question): { key: string; line: ReactNode } | null {
  const continuation = question.continuation;
  const answerKind = resolutionOf(question)?.answer.kind;
  if (
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.none ||
    answerKind === RUN_QUESTION_ANSWER_KIND.hold ||
    answerKind === RUN_QUESTION_ANSWER_KIND.cancel
  )
    return null;
  if (continuation.kind === RUN_QUESTION_CONTINUATION_KIND.withdrawn)
    return {
      key: "withdrawn",
      line: (
        <p className={STATUS_CLASS} role="status">
          {continuationText(continuation)}
        </p>
      )
    };
  const resolution = resolutionOf(question);
  if (
    resolution === undefined ||
    Date.now() - Date.parse(resolution.resolved_at) >= CONTINUATION_IS_NEWS_MS ||
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steered
  )
    return null;
  if (
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.queued ||
    continuation.kind === RUN_QUESTION_CONTINUATION_KIND.steering
  )
    return {
      key: continuation.kind,
      line: (
        <p className={STATUS_CLASS} role="status">
          <Clock size={ICON.XS} aria-hidden />
          {continuationText(continuation)}
        </p>
      )
    };
  return {
    key: "started",
    line: (
      <p className={STATUS_CLASS} role="status">
        <Check size={ICON.XS} aria-hidden />
        Arden picked this up.{" "}
        <button
          type="button"
          className={RUN_CLASS}
          onClick={() => void navigateToRun(continuation.run_id)}
        >
          View progress
        </button>
      </p>
    )
  };
}
