import { useCallback, useState } from "react";
import { loadedTaskIn, taskItemIdOf } from "@/actions/linkRecords";
import type { TaskTarget } from "@/lib/navigation/appDestination";
import { retryWhenServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { useSubscription } from "@/lib/react/useSubscription";
import { useTaskStore } from "@/stores/tasks";

type TaskItemOutcome =
  | { readonly status: "resolved"; readonly itemId: string }
  | { readonly status: "missing" }
  | { readonly status: "failed" };

type TaskItemLookup =
  | { readonly status: "loading" }
  | { readonly status: "resolved"; readonly itemId: string }
  | { readonly status: "missing" }
  | { readonly status: "failed"; readonly retry: () => void };

export function useTaskItemId(target: TaskTarget): TaskItemLookup {
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<{
    readonly ref: string;
    readonly attempt: number;
    readonly outcome: TaskItemOutcome;
  }>();
  const ref = "task_ref" in target ? target.task_ref : null;
  const loaded = useTaskStore((state) => loadedTaskIn(state, target)?.item_id);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  useSubscription(() => {
    if (ref === null) return;
    let current = true;
    const settle = (outcome: TaskItemOutcome) => {
      if (current) setFound({ ref, attempt, outcome });
    };
    const look = () => {
      taskItemIdOf({ task_ref: ref }).then(
        (itemId) => settle(itemId == null ? { status: "missing" } : { status: "resolved", itemId }),
        () => {
          if (serviceNotReady()) {
            retryWhenServiceReady({
              key: `task-ref:${ref}`,
              retry: look,
              failed: () => settle({ status: "failed" })
            });
            return;
          }
          settle({ status: "failed" });
        }
      );
    };
    look();
    return () => {
      current = false;
    };
  }, [ref, attempt]);
  if ("item_id" in target) return { status: "resolved", itemId: target.item_id };
  if (loaded !== undefined) return { status: "resolved", itemId: loaded };
  if (found?.ref !== target.task_ref || found.attempt !== attempt) return { status: "loading" };
  return found.outcome.status === "failed" ? { status: "failed", retry } : found.outcome;
}
