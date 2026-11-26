import { useContext } from "react";
import { ContinuityMark } from "@/features/chat/lib/continuityMark";
import { Marker, MarkerContent } from "@/components/ui/Marker";

export function NewLineFor({
  recordKey: key
}: {
  recordKey: string | undefined | readonly string[];
}): React.JSX.Element | null {
  const mark = useContext(ContinuityMark);
  if (key === undefined || mark.before === null) return null;
  if (typeof key === "string" ? mark.before !== key : !key.includes(mark.before)) return null;
  return <NewLine label={mark.label} />;
}

export function NewLine({ label }: { label: string }): React.JSX.Element {
  return (
    <Marker
      variant="separator"
      role="status"
      className="board-new text-ink! font-medium"
      data-new-line
    >
      <MarkerContent>{label}</MarkerContent>
    </Marker>
  );
}
