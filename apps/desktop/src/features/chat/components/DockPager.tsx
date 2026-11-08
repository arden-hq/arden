import { ChevronLeft, ChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";

export function DockPager({
  index,
  total,
  onTurn
}: {
  index: number;
  total: number;
  onTurn: (step: number) => void;
}) {
  if (total < 2) return null;
  return (
    <span className="ask-dock__pager arden-icon-row">
      <Button iconOnly size="2xs" iconTone="faint" title="Previous" onClick={() => onTurn(-1)}>
        <ChevronLeft size={ICON.XS} />
      </Button>
      <span className="ask-dock__count">
        {index + 1} of {total}
      </span>
      <Button iconOnly size="2xs" iconTone="faint" title="Next" onClick={() => onTurn(1)}>
        <ChevronRight size={ICON.XS} />
      </Button>
    </span>
  );
}
