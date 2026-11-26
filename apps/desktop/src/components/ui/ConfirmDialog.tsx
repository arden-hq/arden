import { useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { isImeKey } from "@/lib/dom/keyboard";
import { useFocusWhen } from "@/lib/react/useFocusWhen";
import { KEY } from "@/lib/dom/keys";

interface ConfirmField {
  label: string;
  value: string;
  onChange: (next: string) => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  cancelLabel,
  confirmLabel,
  tone = "danger",
  busy = false,
  confirmDisabled = false,
  elevated = false,
  field,
  onCancel,
  onConfirm
}: {
  open: boolean;
  title: string;
  message?: string | undefined;
  cancelLabel: string;
  confirmLabel: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  confirmDisabled?: boolean;
  elevated?: boolean;
  field?: ConfirmField | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}): React.JSX.Element {
  const blocked = busy || confirmDisabled;
  return (
    <Dialog
      open={open}
      size="sm"
      role="alertdialog"
      ariaLabel={title}
      elevated={elevated}
      onClose={onCancel}
      footer={
        <>
          <Button variant="quiet" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone}
            autoFocus={field === undefined}
            onClick={onConfirm}
            disabled={blocked}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <h2 className="dialog__confirm-title">{title}</h2>
      {message === undefined ? null : <p className="dialog__confirm-message">{message}</p>}
      {field === undefined ? null : (
        <ConfirmDialogField field={field} open={open} onEnter={blocked ? undefined : onConfirm} />
      )}
    </Dialog>
  );
}

function ConfirmDialogField({
  field,
  open,
  onEnter
}: {
  field: ConfirmField;
  open: boolean;
  onEnter: (() => void) | undefined;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  useFocusWhen(open, () => inputRef.current?.select());
  return (
    <Input
      ref={inputRef}
      className="dialog__confirm-field"
      aria-label={field.label}
      value={field.value}
      autoFocus
      spellCheck={false}
      onChange={(event) => field.onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== KEY.enter || isImeKey(event)) return;
        event.preventDefault();
        onEnter?.();
      }}
    />
  );
}
