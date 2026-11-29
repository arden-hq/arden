import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { HelpCircle } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export function ApprovalWhy({ why }: { why: string | undefined }): React.JSX.Element | null {
  const [pinned, setPinned] = useState(false);
  if (why === undefined) return null;
  return (
    <Button
      iconOnly
      iconTone="faint"
      aria-label="Why Arden asks"
      tooltip={why}
      tooltipSide="top"
      tooltipOpen={pinned}
      onClick={() => setPinned((open) => !open)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setPinned(false);
      }}
      onBlur={() => setPinned(false)}
    >
      <HelpCircle size={ICON.SM} aria-hidden />
    </Button>
  );
}
