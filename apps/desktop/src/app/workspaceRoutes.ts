import { createElement } from "react";
import { AutomationFailures } from "@/app/AutomationFailures";
import { measureAsyncPhase } from "@/lib/dom/mainThreadPerformance";
import { configureWorkspaceRoutes } from "@/lib/navigation/workspaceRoutes";

configureWorkspaceRoutes({
  automations: () =>
    measureAsyncPhase("route:automations", async () => {
      const { AutomationsModal } =
        await import("@/features/automations/components/AutomationsModal");
      return function AutomationsPage() {
        return createElement(AutomationsModal, { failures: createElement(AutomationFailures) });
      };
    }),
  memory: () =>
    measureAsyncPhase(
      "route:memory",
      async () => (await import("@/features/memory/components/MemorySurface")).MemorySurface
    )
});
