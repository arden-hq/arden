import { MOBILE_DETAIL } from "@/lib/protocolValues/states";
import { QUESTION_TEXT } from "@arden-hq/protocol/runs";
import {
  MOBILE_DIFF_LINE_KIND,
  MOBILE_CHANGE_KIND,
  MOBILE_ASK_KIND
} from "@/lib/protocolValues/mobile";
import { useState } from "react";
import type { MobileAsk } from "@arden-hq/protocol/mobile";
import {
  APPROVED_AS,
  ARGUMENT_EDITS,
  DECISION_ASKED,
  FOLDER_ATTACH,
  RELAY_COMMAND,
  STANDING_GRANT,
  TOOL_DECISION
} from "@arden-hq/protocol/chat";
import { DECISION_WORD } from "@arden-hq/protocol/permissions";
import { sleep } from "@arden-hq/std/sleep";
import { submitToolResult } from "@/api/chat";
import { answerQuestion } from "@/api/questions";
import {
  NotchChoice,
  NotchChoices,
  NotchFoot,
  NotchInfo,
  NotchPayload,
  NotchRound,
  NotchSaid
} from "@/components/layout/NotchParts";
import { useMutationState } from "@/hooks/useMutationState";
import { notchDecideBridge } from "@/lib/desktop/bridge";
import { withDecision, type DecisionPhase } from "@/stores/decision-receipts";
import { SETTLE_MS } from "../lib/notchPanel";
import type { NotchAsk } from "../lib/notchView";
import { Composer } from "./Composer";

type Approval = Extract<MobileAsk, { readonly kind: "approval" }>;
type Question = Extract<MobileAsk, { readonly kind: "question" }>;
type Answer = Parameters<typeof answerQuestion>[1]["answer"];

const DIFF_LINES = 12;
const FAILED = "Couldn’t send your answer. Open the chat in Arden to answer there.";

export function AskCard({
  shown: { ask },
  onSettled,
  onTyping
}: {
  readonly shown: NotchAsk;
  readonly onSettled: (sent: boolean) => void;
  readonly onTyping: (on: boolean) => void;
}): React.JSX.Element {
  const answering = useMutationState();
  const [picked, setPicked] = useState<readonly string[]>([]);
  const busy = answering.busy || answering.saved;
  const failed = answering.error !== null;
  const settle = async (send: () => Promise<unknown>, sent: boolean): Promise<boolean> => {
    const ok = await answering.run(async () => {
      await send();
      onSettled(sent);
    });
    if (!ok) setPicked([]);
    return ok;
  };
  if (ask.kind === MOBILE_ASK_KIND.approval) {
    const decide = (approved: boolean) => {
      const attempt = crypto.randomUUID();
      const tell = (phase: DecisionPhase) =>
        void notchDecideBridge()?.({
          phase,
          attempt,
          runId: ask.run_id,
          toolId: ask.tool_id,
          sessionId: ask.session_id,
          askedAt: ask.asked_at
        })?.catch(() => undefined);
      void settle(
        () =>
          withDecision(tell, () =>
            submitToolResult({
              runId: ask.run_id,
              toolId: ask.tool_id,
              result: "",
              decision: approved
                ? {
                    kind: TOOL_DECISION.approved,
                    grant: { kind: STANDING_GRANT.once },
                    folder: FOLDER_ATTACH.keep,
                    edits: { kind: ARGUMENT_EDITS.asAsked },
                    as: APPROVED_AS.asAsked
                  }
                : { kind: TOOL_DECISION.denied, grant: { kind: STANDING_GRANT.once } },
              asked: { kind: DECISION_ASKED.unstated },
              command: { kind: RELAY_COMMAND.none }
            })
          ),
        approved
      );
    };
    const change = changeText(ask);
    return (
      <>
        <NotchInfo name={ask.place} line={ask.title} />
        {change !== undefined && <NotchPayload mono={change.mono}>{change.text}</NotchPayload>}
        <NotchFoot failed={failed ? FAILED : undefined}>
          <NotchRound
            kind="deny"
            label={DECISION_WORD.deny}
            disabled={busy}
            onPress={() => decide(false)}
          />
          <NotchRound
            kind="send"
            label={DECISION_WORD.allowOnce}
            disabled={busy}
            onPress={() => decide(true)}
          />
        </NotchFoot>
      </>
    );
  }
  const answer = (value: Answer) =>
    settle(
      () =>
        Promise.all([
          answerQuestion(ask.question_id, { client_id: crypto.randomUUID(), answer: value }),
          sleep(SETTLE_MS)
        ]),
      false
    );
  const toggle = (id: string) =>
    setPicked((now) => (now.includes(id) ? now.filter((item) => item !== id) : [...now, id]));
  return (
    <>
      <NotchInfo name={ask.place} question={ask.prompt} />
      {ask.detail.kind === MOBILE_DETAIL.detailed && <NotchSaid quiet>{ask.detail.text}</NotchSaid>}
      {ask.options.length > 0 && (
        <NotchChoices label="Choices" failed={failed ? FAILED : undefined}>
          {ask.options.map((option) => (
            <NotchChoice
              key={option.id}
              label={option.label}
              detail={
                option.detail.kind === MOBILE_DETAIL.detailed ? option.detail.text : undefined
              }
              picked={picked.includes(option.id)}
              disabled={busy}
              onPick={() => {
                if (ask.multiple) return toggle(option.id);
                setPicked([option.id]);
                void answer({ kind: "choice", choice_id: option.id });
              }}
            />
          ))}
        </NotchChoices>
      )}
      {ask.multiple && ask.options.length > 0 && (
        <NotchFoot>
          <NotchRound
            kind="send"
            label="Send"
            disabled={busy || picked.length === 0}
            onPress={() =>
              void answer({
                kind: "choices",
                choice_ids: [...picked],
                typed: { kind: QUESTION_TEXT.none }
              })
            }
          />
        </NotchFoot>
      )}
      {ask.options.length === 0 && (
        <Composer
          label={answerLabel(ask)}
          placeholder="Answer"
          onSend={async (text) => {
            if (!(await answer({ kind: "text", text }))) throw new Error(FAILED);
          }}
          onTyping={onTyping}
        />
      )}
    </>
  );
}

const answerLabel = (ask: Question): string => `Answer ${ask.place}`;

function changeText(ask: Approval): { readonly text: string; readonly mono: boolean } | undefined {
  const { change } = ask;
  switch (change.kind) {
    case MOBILE_CHANGE_KIND.summary:
      return change.text === ask.title ? undefined : { text: change.text, mono: false };
    case MOBILE_CHANGE_KIND.command:
      return { text: change.command, mono: true };
    case MOBILE_CHANGE_KIND.diff: {
      const lines = change.files.flatMap((file) => [
        file.file,
        ...file.lines
          .filter((line) => line.kind !== MOBILE_DIFF_LINE_KIND.context)
          .map((line) => `${line.kind === MOBILE_DIFF_LINE_KIND.added ? "+" : "-"} ${line.text}`)
      ]);
      return { text: lines.slice(0, DIFF_LINES).join("\n"), mono: true };
    }
  }
}
