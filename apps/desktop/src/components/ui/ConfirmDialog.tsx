import { useRef } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { isImeKey } from "@/lib/dom/keyboard";
import { useFocusWhen } from "@/lib/react/useFocusWhen";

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
      <h2 className="my-0 text-ink text-subsection font-semibold tracking-[var(--tracking-heading)]">
        {title}
      </h2>
      {message === undefined ? null : (
        <p className="mt-2 mb-0 text-muted text-label leading-[var(--leading-body)]">{message}</p>
      )}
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
    <div className="w-full mt-3">
      <Input
        ref={inputRef}
        aria-label={field.label}
        value={field.value}
        autoFocus
        spellCheck={false}
        onChange={(event) => field.onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeKey(event)) return;
          event.preventDefault();
          onEnter?.();
        }}
      />
    </div>
  );
}
