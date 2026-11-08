import { Plus, Trash2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { Button } from "@/components/ui/Button";

export function AddBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" leadingIcon={Plus} onClick={onClick}>
      {label}
    </Button>
  );
}

export function RemoveBtn({ onClick }: { onClick: () => void }) {
  return (
    <Button iconOnly size="lg" iconTone="faint" onClick={onClick} aria-label="Remove">
      <Trash2 size={ICON.SM} />
    </Button>
  );
}
