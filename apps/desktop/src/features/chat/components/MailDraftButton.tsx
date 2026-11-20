import { UI_ROLE } from "@/stores/types";
import { GooglePermissionIssue } from "@/domain/approval/googleConsent";
import { useEffect, useRef, useState } from "react";
import { allowDrafts } from "@/actions/gmailDrafts";
import { Button } from "@/components/ui/Button";
import { reportActionFailure } from "@/lib/format/actionFailure";
import { getState } from "@/stores";

type DraftPhase = "idle" | "saving" | "consent";

const DRAFT_LABEL: Record<DraftPhase, string> = {
  idle: "Save draft",
  saving: "Saving…",
  consent: "Waiting for Google…"
};

export function MailDraftButton({
  account,
  tabIndex,
  disabled,
  onSave
}: {
  account: string;
  tabIndex: number;
  disabled: boolean;
  onSave: () => void;
}) {
  const [phase, setPhase] = useState<DraftPhase>("idle");
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);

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
        getState().appendLocalMessage({
          id: crypto.randomUUID(),
          role: UI_ROLE.error,
          content: reportActionFailure("save mail draft", error)
        });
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
      {DRAFT_LABEL[phase]}
    </Button>
  );
}
