import { Meter, MeterField } from "@/components/ui/Meter";
import { useMutationState } from "@/hooks/useMutationState";
import { Input } from "@/components/ui/Input";
import "@/components/ui/work-rows.css";
import { ENTER_KEY, ESCAPE_KEY } from "@/lib/shell/shortcuts";
import { useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useTimeTicker } from "@/hooks/useTimeTicker";
import type { RunQuestion as Question } from "@arden-hq/protocol/runs";
import type { SpaceTask } from "@/api/spaces";
import { formatMessageTime, formatPastInWords } from "@/lib/format/format";
import { resolveQuestion } from "@/actions/questions";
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
import { navigateToRun } from "@/actions/navigation";
import {
  continuationText,
  pickedAnswer,
  questionAnswerFailureMessage
} from "@/domain/run/runQuestion";
import { AskPart, AskShell, type AskHead } from "@/components/ui/AskShell";
import { CardFoot } from "@/components/ui/CardParts";
import { FocusAsk } from "@/components/domain/FocusAsk";
import { Check, Clock } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { questionContext } from "@/domain/run/questionContext";
import { answerText, continuityRecordKey, OFFER_CLOSE } from "@/components/domain/askAnswers";
import { InlineError } from "@/components/ui/InlineError";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";

type Answer = Parameters<typeof resolveQuestion>[1];

export type OptionKeys = ComponentType<{
  questionId: string;
  answer: (event: KeyboardEvent) => "absent" | "ready";
  fire: (event: KeyboardEvent) => void;
}>;

const CONTINUATION_IS_NEWS_MS = 10 * 60_000;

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
}) {
  const cached = useQuestionStore((state) => state.records.get(supplied.question_id));
  const question = scopeOwned(cached, supplied);
  const context = useMemo(
    () => questionContext(question.content.detail),
    [question.content.detail]
  );
  const timed = question.status === "open" && question.timer?.status === "pending";
  const now = useTimeTicker(timed ? 1000 : null);
  const remaining =
    question.timer === undefined
      ? 0
      : Math.min(
          question.timer.seconds,
          Math.max(0, Math.ceil((Date.parse(question.timer.expires_at) - now) / 1000))
        );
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
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const record = continuityRecordKey(question, continuity);
  const proposal = question.contract_proposal;
  const named =
    task ?? (proposal === undefined ? null : { item_id: proposal.item_id, text: proposal.task });
  const taskId = task?.item_id ?? question.context.task?.item_id;
  const onTask = taskId !== undefined;
  const offering = question.permission_offer !== null;
  const holds = onTask && !offering && proposal === undefined;
  let closeLabel = holds ? "Keep on hold" : "Skip";
  if (offering) closeLabel = OFFER_CLOSE;
  const choices = question.content.choices.filter(
    (choice) => closeLabel !== "Skip" || choice.label.trim().toLowerCase() !== "skip"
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
  if (question.focus_choice !== null) {
    return <FocusAsk question={question} mutable={mutable} head={headFor} record={record} />;
  }
  const actionable = mutable && question.status === "open";
  const explained = choices.some((choice) => choice.detail !== undefined);
  const multiple = question.content.multiple === true && choices.length > 0;
  const togglePick = (choiceId: string) => {
    const next = new Set(picked);
    if (!next.delete(choiceId)) next.add(choiceId);
    setPicked(next);
    if (answering && composer !== undefined)
      answerInComposer({ sessionId: composer, questionId: question.question_id, picked: next });
  };
  const writeAnswer = () => {
    if (composer === undefined) {
      setEditing(true);
      return;
    }
    answerInComposer(
      answering ? undefined : { sessionId: composer, questionId: question.question_id, picked }
    );
    if (!answering) document.getElementById("message-input")?.focus({ preventScroll: true });
  };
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
  const inlineOther = composer === undefined && (explained || multiple);
  const words = editing || inlineOther ? draft : undefined;
  const sendPicked = () => {
    const answer = pickedAnswer(question, picked, words);
    if (answer !== undefined && actionable && !busy) void submit(answer);
  };
  if (question.status === "resolved") {
    const status = offer ? null : continuationStatus(question);
    return (
      <AskShell
        state="resolved"
        reading={`resolved:${status?.key ?? "none"}`}
        head={headFor(
          question.resolution ? (
            <>Answered {formatMessageTime(Date.parse(question.resolution.resolved_at))}</>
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
          <p className="ask-block__answer">
            <span className="ask-block__answer-label">Your answer:</span>
            <span className="ask-block__answer-text">{answerText(question)}</span>
          </p>
        </AskPart>
      </AskShell>
    );
  }

  if (question.status !== "open") {
    const paused = question.status === "suspended";
    return (
      <AskShell
        state="resolved"
        reading={question.status}
        head={headFor(`Asked ${formatPastInWords(question.created_at)}`)}
        heading={question.content.prompt}
        status={
          <p className="ask-block__status" role="status">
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
      className="ask-block__free-field"
      value={draft}
      placeholder="Write your answer"
      aria-label="Your answer"
      disabled={!freeEnabled}
      autoFocus
      onChange={(event) => setQuestionDraft(question.question_id, event.target.value)}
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
  const cancelEditing = choices.length > 0 ? () => setEditing(false) : null;
  const openHead = headFor(`Asked ${formatPastInWords(question.created_at)}`);
  const contextActions = context.actions ? (
    <Markdown
      content={context.actions}
      className="ask-block__context-actions"
      standaloneLinkActions
    />
  ) : (
    taskId !== undefined &&
    question.content.detail === null &&
    !offering && (
      <Button size="sm" onClick={() => openTaskPeek(taskId)}>
        Open task
      </Button>
    )
  );

  const otherField = (
    <form
      className="ask-block__other-form"
      data-escape-scope
      onSubmit={(event) => {
        event.preventDefault();
        submitFree();
      }}
    >
      <input
        ref={otherInput}
        className="ask-block__other-input"
        value={draft}
        placeholder="Something else…"
        aria-label="Something else"
        disabled={!freeEnabled}
        onChange={(event) => setQuestionDraft(question.question_id, event.target.value)}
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
          className="ask-block__other-send"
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
  const digitTarget = (event: KeyboardEvent): string | "other" | undefined => {
    const n = Number(event.key);
    if (!freeEnabled || editing) return undefined;
    if (n >= 1 && n <= choiceCount) return choices[n - 1]?.id;
    return n === choiceCount + 1 && other !== null && choiceCount > 0 ? "other" : undefined;
  };
  const pickByDigit = (event: KeyboardEvent) => {
    const target = digitTarget(event);
    if (target === undefined) return;
    if (target === "other") {
      if (other?.kind === "field") otherInput.current?.focus();
      else writeAnswer();
    } else if (multiple) togglePick(target);
    else void submit({ kind: "choice", choice_id: target });
  };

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
              {timed && <time className="ask-block__countdown">{countdown}</time>}
              {timed && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!freeEnabled}
                  onClick={() => void submit({ kind: "wait" })}
                >
                  Wait for me
                </Button>
              )}
            </>
          )
        }
      }
      heading={question.content.prompt}
      status={error ? <InlineError>{error}</InlineError> : null}
      questionId={question.question_id}
      record={record}
      footer={
        <>
          {listed && (
            <CardFoot end={closeButton}>
              {contextActions}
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
            <CardFoot end={closeButton}>
              {contextActions}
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
              {contextActions}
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
              {closeButton}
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
      {context.body && (
        <AskPart kind="detail">
          <div className="ask-block__detail" title={inlineLabel(context.body)}>
            <Markdown content={context.body} className="typeset-compact" />
          </div>
        </AskPart>
      )}
      {timed && question.timer !== undefined && (
        <AskPart kind="timer">
          <div className="ask-block__timer">
            <MeterField readout={openHead === null ? countdown : undefined}>
              <Meter
                value={Math.min(remaining, question.timer.seconds)}
                max={question.timer.seconds}
                tone="ink"
                role="meter"
                label="Time remaining before the first choice is used"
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

const digitKey = (n: number) => (n > 9 ? undefined : String(n));

type OtherRow =
  | { kind: "field"; filled: boolean; field: ReactNode }
  | { kind: "button"; open: boolean; onOpen: () => void }
  | null;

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
        className="arden-select-mark ask-block__mark"
        aria-hidden
        data-checked={checked ? "true" : undefined}
      >
        <Check size={ICON.XS} />
      </span>
    );
  return (
    <div
      className="ask-block__choices"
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
          className="ask-block__choice"
          disabled={disabled}
          leading={mark(picked?.has(choice.id) ?? false)}
          shortcut={numbered ? digitKey(index + 1) : undefined}
          aria-keyshortcuts={numbered && index < 9 ? String(index + 1) : undefined}
          onClick={() => onPick(choice.id)}
        >
          <span className="ask-block__choice-text">
            <span className="ask-block__choice-label">{choice.label}</span>
            {choice.detail !== undefined && (
              <span className="ask-block__choice-detail">{choice.detail}</span>
            )}
          </span>
        </ContextMenuItem>
      ))}
      {other !== null &&
        (other.kind === "field" ? (
          <MenuFieldRow
            className="ask-block__choice ask-block__other"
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
            className="ask-block__choice"
            disabled={disabled}
            leading={mark(other.open)}
            shortcut={numbered ? digitKey(choices.length + 1) : undefined}
            aria-keyshortcuts={
              numbered && choices.length < 9 ? String(choices.length + 1) : undefined
            }
            onClick={other.onOpen}
          >
            <span className="ask-block__choice-text">
              <span className="ask-block__choice-label ask-block__choice-label--other">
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
  if (continuation === null || question.resolution?.answer.kind === "hold") return null;
  if (continuation.kind === "withdrawn")
    return {
      key: "withdrawn",
      line: (
        <p className="ask-block__status" role="status">
          {continuationText(continuation)}
        </p>
      )
    };
  if (!continuationIsNews(question)) return null;
  if (continuation.kind === "steered") return null;
  if (continuation.kind === "queued" || continuation.kind === "steering")
    return {
      key: continuation.kind,
      line: (
        <p className="ask-block__status" role="status">
          <Clock size={ICON.XS} aria-hidden />
          {continuationText(continuation)}
        </p>
      )
    };
  return {
    key: "started",
    line: (
      <p className="ask-block__status" role="status">
        <Check size={ICON.XS} aria-hidden />
        Arden picked this up.{" "}
        <button
          type="button"
          className="ask-block__run"
          onClick={() => void navigateToRun(continuation.run_id)}
        >
          View progress →
        </button>
      </p>
    )
  };
}

function continuationIsNews(question: Question): boolean {
  return (
    question.resolution !== null &&
    Date.now() - Date.parse(question.resolution.resolved_at) < CONTINUATION_IS_NEWS_MS
  );
}
