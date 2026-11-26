import { useState } from "react";
import { updateBridge } from "@/lib/desktop/bridge";
import { showNotice } from "@/lib/toast/toast";
import { useSubscription } from "@/lib/react/useSubscription";

const NO_UPDATES: UpdateStatus = {
  state: { kind: "disabled" },
  row: {
    label: "Check for updates",
    icon: "refresh",
    trailing: undefined,
    trailingAction: false,
    busy: false,
    attention: false,
    enabled: false,
    action: "none",
    title: undefined
  }
};

export function useUpdateState(): UpdateStatus {
  const [status, setStatus] = useState<UpdateStatus>(NO_UPDATES);
  useSubscription(() => {
    const bridge = updateBridge();
    if (bridge === undefined) return;
    let live = true;
    const unsubscribe = bridge.onStatus((next) => {
      live = false;
      setStatus(next);
    });
    void bridge.status().then((first) => {
      if (live) setStatus(first);
    });
    return unsubscribe;
  }, []);
  return status;
}

export async function actOnUpdate(from: "row" | "notice" = "row"): Promise<void> {
  await updateBridge()?.act(from);
}

export function useUpdateNotices(): void {
  useSubscription(() => {
    const bridge = updateBridge();
    if (bridge === undefined) return;
    return bridge.onNotice((notice) => {
      const { action } = notice;
      showNotice(
        {
          title: notice.title,
          ...(notice.detail === undefined ? {} : { detail: notice.detail }),
          ...(notice.status === undefined ? {} : { status: notice.status }),
          ...(action === undefined
            ? {}
            : { action: { label: action.label, onClick: () => void actOnUpdate("notice") } })
        },
        "app-update"
      );
    });
  }, []);
}
