import { useState, useSyncExternalStore } from "react";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import {
  answerAsk,
  currentAsk,
  subscribeAsk,
  type PendingAsk,
  PENDING_ASK_KIND
} from "@/lib/desktop/ask";

export function AskHost(): React.JSX.Element {
  const ask = useSyncExternalStore(subscribeAsk, currentAsk);
  const [shown, setShown] = useState<PendingAsk | null>(null);
  const [text, setText] = useState("");
  if (ask !== null && ask !== shown) {
    setShown(ask);
    setText(ask.kind === PENDING_ASK_KIND.text ? ask.question.initial : "");
  }
  const field =
    shown?.kind === PENDING_ASK_KIND.text
      ? { label: shown.question.label, value: text, onChange: setText }
      : undefined;
  return (
    <ConfirmDialog
      open={ask !== null}
      title={shown?.question.title ?? ""}
      message={shown?.kind === PENDING_ASK_KIND.confirm ? shown.question.message : undefined}
      cancelLabel="Cancel"
      confirmLabel={shown?.question.confirmLabel ?? ""}
      tone={
        shown?.kind === PENDING_ASK_KIND.confirm ? (shown.question.tone ?? "danger") : "primary"
      }
      field={field}
      onCancel={() => answerAsk(field === undefined ? false : null)}
      onConfirm={() => answerAsk(field === undefined ? true : text)}
    />
  );
}
