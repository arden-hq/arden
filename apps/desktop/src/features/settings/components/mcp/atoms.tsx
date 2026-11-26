import { Trash2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";

export function AddBtn({
  label,
  onClick
}: {
  label: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <Button variant="ghost" onClick={onClick}>
      {label}
    </Button>
  );
}

export function RemoveBtn({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <Button iconOnly size="lg" iconTone="faint" onClick={onClick} aria-label="Remove">
      <Trash2 size={ICON.SM} />
    </Button>
  );
}
