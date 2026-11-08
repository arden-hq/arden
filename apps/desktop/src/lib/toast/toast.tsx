import { toast as sonner } from "sonner";
import { ArdenToastCard } from "@/components/ui/ArdenToastCard";
import { NoticeToastCard, type Notice } from "@/components/ui/NoticeToastCard";
import { TOAST_LIFETIME_MS } from "@/lib/toast/taskToast";
import type { Toast } from "@/lib/toast/taskToast";

type ToastOpenResult = { ok: true } | { ok: false; error: string };
type ToastOpener = (target: Toast["target"]) => Promise<ToastOpenResult>;
let openTarget: ToastOpener;

export function configureToastOpener(open: ToastOpener): void {
  openTarget = open;
}

export function showToast(toast: Toast): void {
  sonner.custom(
    () => (
      <ArdenToastCard
        toast={toast}
        onOpen={() => openToast(toast)}
        onDismiss={() => hideToast(toast.id)}
      />
    ),
    { id: toast.id, duration: TOAST_LIFETIME_MS }
  );
}

export function hideToast(id: string): void {
  sonner.dismiss(id);
}

async function openToast(toast: Toast): Promise<void> {
  const result = await openTarget(toast.target);
  hideToast(toast.id);
  if (!result.ok) {
    showToast({
      id: `${toast.id}:failed`,
      title: toast.title,
      detail: result.error,
      status: "failed",
      target: toast.target
    });
  }
}

export function showNotice(notice: Notice, id?: string): void {
  sonner.custom((toastId) => <NoticeToastCard id={toastId} notice={notice} />, {
    ...(id === undefined ? {} : { id }),
    duration: TOAST_LIFETIME_MS
  });
}
