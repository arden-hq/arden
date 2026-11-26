import { useSpaceMutable } from "./SpaceMutationContext";
import { useRef, useState, type JSX } from "react";

import { generateSpaceInstructions, updateSpaceSettings } from "@/actions/spaces/detail";
import { Button } from "@/components/ui/Button";
import { NoteTextarea } from "@/components/ui/NoteField";
import { CardFoot } from "@/components/ui/CardParts";
import { Card } from "@/components/layout/Layout";
import { getState, useStore } from "@/stores";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { useMutationState } from "@/hooks/useMutationState";
import { reportActionFailure } from "@/lib/format/actionFailure";
import {
  SPACE_CHANGE,
  SPACE_EXPECTED,
  SPACE_INSTRUCTIONS,
  SPACE_INSTRUCTIONS_INPUT,
  type SpaceInstructions as SpaceInstructionsState
} from "@arden-hq/protocol/spaces";

const instructionsText = (instructions: SpaceInstructionsState | undefined): string =>
  instructions?.kind === SPACE_INSTRUCTIONS.manual ||
  instructions?.kind === SPACE_INSTRUCTIONS.generated
    ? instructions.text
    : "";

async function drainQueuedSaves(
  queued: { current: string | undefined },
  spaceKey: string,
  setError: (message: string | null) => void
): Promise<void> {
  while (queued.current !== undefined) {
    const next = queued.current;
    queued.current = undefined;
    if (next === instructionsText(getState().spaces.recordsById[spaceKey]?.instructions).trim())
      continue;
    setError(null);
    try {
      await updateSpaceSettings(spaceKey, {
        expected: { kind: SPACE_EXPECTED.latest },
        changes: [
          {
            kind: SPACE_CHANGE.instructions,
            instructions:
              next === ""
                ? { kind: SPACE_INSTRUCTIONS_INPUT.cleared }
                : { kind: SPACE_INSTRUCTIONS_INPUT.written, text: next }
          }
        ]
      });
    } catch (cause) {
      setError(
        `Couldn’t save the instructions. ${reportActionFailure("save the instructions", cause)}`
      );
    }
  }
}

export function SpaceInstructions({ spaceKey }: { spaceKey: string }): JSX.Element | null {
  const mutable = useSpaceMutable();
  const space = useStore((state) => state.spaces.recordsById[spaceKey]);
  const stored = instructionsText(space?.instructions);
  const generated = space?.instructions.kind === SPACE_INSTRUCTIONS.generated;
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  const mutation = useMutationState<"save" | "write">();
  const { busy, error, fail } = mutation;
  const writing = mutation.isBusy("write");
  const saving = useRef(false);
  const queuedSave = useRef<string | undefined>(undefined);

  if (seen !== stored) {
    setSeen(stored);
    if (draft === seen) setDraft(stored);
  }

  if (!space) return null;

  const save = async (): Promise<void> => {
    if (!mutable || writing) return;
    queuedSave.current = draft.trim();
    if (saving.current) return;
    saving.current = true;
    await mutation
      .runAs("save", () => drainQueuedSaves(queuedSave, spaceKey, fail))
      .finally(() => {
        saving.current = false;
      });
  };

  const write = async (): Promise<void> => {
    if (!mutable || busy) return;
    await mutation.runAs(
      "write",
      async () => {
        await generateSpaceInstructions(spaceKey);
      },
      (cause) =>
        `Couldn’t write the instructions. ${reportActionFailure("write the instructions", cause)}`
    );
  };

  const offered = generated || !stored.trim();

  const draftedNote =
    generated && stored.trim()
      ? "Arden drafted these from your Memory. Adjust anything it missed."
      : undefined;
  const note = error || (writing ? "Writing from this Space’s Memory…" : draftedNote);

  return (
    <Card kind="hang" label="This Space’s instructions">
      <NoteTextarea
        value={draft}
        rows={1}
        spellCheck={false}
        readOnly={!mutable}
        disabled={writing}
        aria-label="Space instructions"
        placeholder="What is this Space for?"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => void save()}
      />
      {(note !== undefined || (offered && mutable)) && (
        <CardFoot
          end={
            offered &&
            mutable && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!mutable || busy}
                onClick={() => void write()}
              >
                {stored.trim() ? "Rewrite" : "Draft instructions"}
              </Button>
            )
          }
        >
          <small className="min-w-0 text-2xs leading-[var(--leading-metadata)] text-muted">
            {note !== undefined && (
              <BlurSwap swapKey={note} className="max-w-full">
                {note}
              </BlurSwap>
            )}
          </small>
        </CardFoot>
      )}
    </Card>
  );
}
