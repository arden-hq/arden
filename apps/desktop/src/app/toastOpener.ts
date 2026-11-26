import { configureToastOpener } from "@/lib/toast/toast";
import {
  navigateToAutomationTarget,
  navigateToAutomations,
  navigateToDestination,
  navigateToSession
} from "@/actions/navigation";
import { TOAST_TARGET_KIND } from "@/lib/toast/taskToast";

configureToastOpener(async (target) => {
  switch (target.kind) {
    case TOAST_TARGET_KIND.session:
      await navigateToSession(target.sessionId);
      return { ok: true };
    case TOAST_TARGET_KIND.automation:
      if (target.taskId) await navigateToAutomationTarget(target.taskId, { run: "latest" });
      else await navigateToAutomations(null);
      return { ok: true };
    case TOAST_TARGET_KIND.destination:
      return navigateToDestination(target.destination);
  }
});
