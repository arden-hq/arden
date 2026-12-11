import type { Ref } from "react";
import { Terminal } from "@/components/icons";
import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";
import { ICON } from "@/lib/theme/icons";
import {
  dropTypedTerminalInput,
  typedTerminalNote,
  useArdenTerminalsStore
} from "@/stores/arden-terminals";

export function ComposerTerminalNote({
  ref,
  sessionId
}: {
  ref?: Ref<HTMLDivElement> | undefined;
  sessionId: string;
}): React.JSX.Element | null {
  const note = useArdenTerminalsStore((state) => typedTerminalNote(state.typed, sessionId));
  if (note === undefined) return null;
  return (
    <ComposerRailItem
      ref={ref}
      icon={<Terminal aria-hidden size={ICON.SM} className="shrink-0 text-muted" />}
      onClose={() => dropTypedTerminalInput(sessionId)}
      closeLabel="Don't include"
    >
      <span className="shrink-0 font-medium text-ink-soft">Goes with your next message</span>
      <span className="min-w-0 truncate" title={note}>
        {note}
      </span>
    </ComposerRailItem>
  );
}
