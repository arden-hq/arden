import { useSyncExternalStore } from "react";
import type { PreparedRoute } from "@/lib/navigation/preparedRoute";
import { Button } from "@/components/ui/Button";
import { Callout } from "@/components/ui/Callout";
import { SuspenseLoadingMark } from "@/components/domain/LoadingMark";

export function PreparedRouteView({ route }: { route: PreparedRoute }): React.JSX.Element {
  const state = useSyncExternalStore(route.subscribe, () => route.state);
  if (state === "ready") return <route.Component />;
  if (state === "failed") {
    return (
      <div className="absolute inset-0 grid place-items-center">
        <Callout
          tone="bad"
          title="Couldn’t load this page"
          action={
            <Button size="sm" onClick={() => void route.prepare().catch(() => undefined)}>
              Retry
            </Button>
          }
        />
      </div>
    );
  }
  return <SuspenseLoadingMark label={route.label} fill />;
}
