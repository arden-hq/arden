import { appendError } from "@/actions/_shared";
import { GooglePermissionIssue } from "@/domain/approval/googleConsent";
import { useRef, useState } from "react";
import { allowDrafts } from "@/actions/gmailDrafts";
import { Button } from "@/components/ui/Button";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { useOnMount } from "@/lib/react/useOnMount";

type DraftPhase = "idle" | "saving" | "consent";

const DRAFT_BUSY_LABEL: Record<Exclude<DraftPhase, "idle">, string> = {
  saving: "Saving…",
  consent: "Waiting for Google…"
};

export function MailDraftButton({
  label,
  account,
  tabIndex,
  disabled,
  onSave
}: {
  label: string;
  account: string;
  tabIndex: number;
  disabled: boolean;
  onSave: () => void;
}): React.JSX.Element {
  const [phase, setPhase] = useState<DraftPhase>("idle");
  const running = useRef<AbortController | null>(null);
  useOnMount(() => () => running.current?.abort());

  const save = () => {
    const controller = new AbortController();
    running.current = controller;
    setPhase("saving");
    void allowDrafts(account, controller.signal, () => setPhase("consent")).then(
      () => {
        if (controller.signal.aborted) return;
        setPhase("idle");
        onSave();
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setPhase("idle");
        if (error instanceof GooglePermissionIssue) return;
        appendError(reportActionFailure("save mail draft", error));
      }
    );
  };

  return (
    <Button
      variant="ghost"
      size="sm"
      tabIndex={tabIndex}
      disabled={disabled || phase !== "idle"}
      onClick={save}
    >
      {phase === "idle" ? label : DRAFT_BUSY_LABEL[phase]}
    </Button>
  );
}
