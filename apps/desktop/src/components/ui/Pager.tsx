import { ChevronLeft, ChevronRight } from "@/components/icons";
import { Button } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";
import "@/components/ui/pager.css";

/** The quiet "1 of 3" turner for several cards that share one place. Nothing with one card. */
export function Pager({
  index,
  total,
  onTurn
}: {
  index: number;
  total: number;
  onTurn: (step: number) => void;
}): React.JSX.Element | null {
  if (total < 2) return null;
  return (
    <span className="pager arden-icon-row">
      <Button iconOnly size="2xs" iconTone="faint" title="Previous" onClick={() => onTurn(-1)}>
        <ChevronLeft size={ICON.XS} />
      </Button>
      <span className="pager__count">
        {index + 1} of {total}
      </span>
      <Button iconOnly size="2xs" iconTone="faint" title="Next" onClick={() => onTurn(1)}>
        <ChevronRight size={ICON.XS} />
      </Button>
    </span>
  );
}
