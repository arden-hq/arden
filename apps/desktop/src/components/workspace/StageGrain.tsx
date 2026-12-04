import { useState } from "react";

export function StageGrain({
  centered,
  dimmed = false
}: {
  readonly centered: boolean | null;
  readonly dimmed?: boolean;
}): React.JSX.Element {
  const [held, setHeld] = useState(centered ?? true);
  if (centered !== null && centered !== held) setHeld(centered);
  return (
    <div
      aria-hidden
      data-centered={held ? "true" : "false"}
      data-dimmed={dimmed ? "true" : "false"}
      className="stage-grain"
    >
      <div className="stage-grain__pool" data-pool="default" />
      <div className="stage-grain__pool" data-pool="centered" />
    </div>
  );
}
