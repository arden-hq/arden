import { after } from "@/lib/dom/schedule";
import { useRef } from "react";
import { useMutationState } from "@/hooks/useMutationState";
import { permissionsBridge } from "@/lib/desktop/bridge";
import { Button } from "@/components/ui/Button";
import { parseSystemPermissions } from "@/lib/desktop/systemPermissions";
import { InlineError } from "@/components/ui/InlineError";
import { useSubscription } from "@/lib/react/useSubscription";

export function PermissionRecovery({
  onRetry,
  onDismiss
}: {
  onRetry: (signal?: AbortSignal) => Promise<void>;
  onDismiss: () => void;
}): React.JSX.Element {
  const { error, busy: opening, run, fail: setError } = useMutationState();
  const cancellation = useRef<AbortController | undefined>(undefined);
  useSubscription(() => {
    const bridge = permissionsBridge();
    if (!bridge) return;
    let running = false;
    let active = true;
    const controller = new AbortController();
    cancellation.current = controller;
    const retry = () => {
      if (!active || running) return;
      running = true;
      void onRetry(controller.signal)
        .catch(() => {
          if (active) setError("Still blocked. Check the file’s permissions, then retry.");
        })
        .finally(() => {
          running = false;
        });
    };
    const unsubscribe = bridge.onChanged((value) => {
      try {
        if (parseSystemPermissions(value).helper !== "closed") retry();
      } catch {}
    });
    window.addEventListener("focus", retry);
    const cancelLimit = after(120_000, () => {
      active = false;
      unsubscribe();
      window.removeEventListener("focus", retry);
    });
    return () => {
      active = false;
      controller.abort();
      cancelLimit();
      unsubscribe();
      window.removeEventListener("focus", retry);
    };
  }, [onRetry, setError]);

  return (
    <span
      className="inline-flex flex-wrap items-center gap-1.5 my-1.5 text-metadata text-muted [&>[role=status]]:basis-full [&>[role=alert]]:basis-full"
      role="group"
      aria-label="File access recovery"
    >
      <span role="status">File access is blocked. Your conversation is kept.</span>
      <Button
        size="sm"
        disabled={opening}
        onClick={() => {
          const bridge = permissionsBridge();
          if (!bridge) return;
          void run(
            async () => {
              await bridge.guide("files");
            },
            () => "Open System Settings → Privacy & Security → Files & Folders."
          );
        }}
      >
        Open Settings
      </Button>
      <Button
        size="sm"
        onClick={() =>
          void onRetry(cancellation.current?.signal).catch(() =>
            setError("Still blocked. Check the file’s permissions, then retry.")
          )
        }
      >
        Retry file
      </Button>
      <Button size="sm" variant="ghost" onClick={onDismiss}>
        Dismiss
      </Button>
      <span>
        If your task needs protected folders,{" "}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            void permissionsBridge()
              ?.guide("fullDiskAccess")
              .catch(() => setError("Couldn’t open the guide. Retry from Settings → Permissions."));
          }}
        >
          Review Full Disk Access
        </Button>
      </span>
      {error && <InlineError>{error}</InlineError>}
    </span>
  );
}
