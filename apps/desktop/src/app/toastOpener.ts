import { configureToastOpener } from "@/lib/toast/toast";
import {
  navigateToAutomationTarget,
  navigateToAutomations,
  navigateToDestination,
  navigateToSession
} from "@/actions/navigation";

configureToastOpener(async (target) => {
  switch (target.kind) {
    case "session":
      await navigateToSession(target.sessionId);
      return { ok: true };
    case "automation":
      if (target.taskId) await navigateToAutomationTarget(target.taskId, { run: "latest" });
      else await navigateToAutomations(null);
      return { ok: true };
    case "destination":
      return navigateToDestination(target.destination);
  }
});
