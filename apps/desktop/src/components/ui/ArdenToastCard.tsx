import { ToastLayout } from "@/components/layout/ToastLayout";
import { Button } from "@/components/ui/Button";
import { X } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import type { Toast, ToastStatus } from "@/lib/toast/taskToast";

const TOAST_TONE: Record<ToastStatus, "success" | "danger" | "warning" | "info"> = {
  completed: "success",
  failed: "danger",
  cancelled: "warning",
  info: "info"
};

const TOAST_STATUS_LABEL: Record<ToastStatus, string> = {
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
  info: "suggested"
};

export function ArdenToastCard({
  toast,
  onOpen,
  onDismiss
}: {
  toast: Toast;
  onOpen: () => Promise<void>;
  onDismiss: () => void;
}): React.JSX.Element {
  return (
    <ToastLayout
      tone={TOAST_TONE[toast.status]}
      title={toast.title}
      detail={toast.detail}
      status={TOAST_STATUS_LABEL[toast.status]}
      onOpen={() => void onOpen()}
      actions={{
        kind: "lane",
        controls: (
          <Button
            iconOnly
            size="2xs"
            iconTone="faint"
            aria-label="Dismiss notification"
            onClick={onDismiss}
            className="arden-toast__close"
          >
            <X size={ICON.XS} />
          </Button>
        )
      }}
    />
  );
}
