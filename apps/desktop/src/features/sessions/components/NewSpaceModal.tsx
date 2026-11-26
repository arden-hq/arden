import { SPACE_INSTRUCTIONS_INPUT } from "@arden-hq/protocol/spaces";
import { useId, useState } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { createSpaceApi } from "@/api/sessions";
import { fetchSpacesOverview } from "@/actions/spaces/records";
import { navigateToSpace } from "@/actions/navigation";
import { useStore } from "@/stores";
import { Stack } from "@/components/layout/Layout";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { Button } from "@/components/ui/Button";
import { showToast } from "@/lib/toast/toast";
import { reportActionFailure } from "@/lib/format/actionFailure";

export function NewSpaceModal({
  open,
  onClose
}: {
  open: boolean;
  onClose: () => void;
}): React.JSX.Element {
  const upsertSpaceRecord = useStore((s) => s.upsertSpaceRecord);
  const formId = useId();
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const { busy, run } = useMutationState();

  const close = () => {
    if (busy) return;
    setName("");
    setAbout("");
    onClose();
  };

  const hire = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    const instructions = about.trim() || null;
    await run(
      async () => {
        const space = await createSpaceApi({
          name: trimmed,
          instructions:
            instructions === null
              ? { kind: SPACE_INSTRUCTIONS_INPUT.unwritten }
              : { kind: SPACE_INSTRUCTIONS_INPUT.written, text: instructions }
        });
        upsertSpaceRecord(space);
        void fetchSpacesOverview();
        setName("");
        setAbout("");
        onClose();
        await navigateToSpace(space.space_id);
      },
      {
        describe: (error) =>
          reportActionFailure("create Space", error, {
            context: { name: trimmed },
            refused: "Pick another name, then try again."
          }),
        onError: (detail) =>
          showToast({
            id: `hire-space-fail:${trimmed}`,
            title: "Couldn’t create the Space",
            detail,
            status: "failed",
            target: { kind: "destination", destination: { kind: "home" } }
          })
      }
    );
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      header={{ title: "New Space" }}
      size="sm"
      footer={
        <>
          <Button variant="quiet" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" form={formId} variant="primary" disabled={busy || !name.trim()}>
            Create space
          </Button>
        </>
      }
    >
      <Stack
        as="form"
        id={formId}
        gap="md"
        onSubmit={(event) => {
          event.preventDefault();
          void hire();
        }}
      >
        <Input
          label="Name"
          value={name}
          autoFocus
          onChange={(event) => setName(event.target.value)}
          placeholder="Health, Taxes, Apartment…"
        />
        <Textarea
          label="What belongs in this Space? (optional)"
          value={about}
          onChange={(event) => setAbout(event.target.value)}
          rows={3}
          placeholder="Context, constraints, and what matters here."
        />
      </Stack>
    </Dialog>
  );
}
