import { ConfirmDialog } from "@/components/ui/ConfirmDialog";

export function AutomationDeleteDialog({
  open,
  deleting,
  mutable,
  onCancel,
  onConfirm
}: {
  open: boolean;
  deleting: boolean;
  mutable: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  return (
    <ConfirmDialog
      open={open}
      elevated
      title="Delete this automation?"
      message="Removes its schedule and run history from this view."
      cancelLabel="Cancel"
      confirmLabel={deleting ? "Deleting…" : "Delete automation"}
      busy={deleting}
      confirmDisabled={!mutable}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
