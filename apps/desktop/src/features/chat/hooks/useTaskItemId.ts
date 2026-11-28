import { useState } from "react";
import { loadedTaskIn, taskItemIdOf } from "@/actions/linkRecords";
import type { TaskTarget } from "@/lib/navigation/appDestination";
import { retryWhenServiceReady, serviceNotReady } from "@/lib/desktop/serviceLifecycle";
import { useSubscription } from "@/lib/react/useSubscription";
import { useTaskStore } from "@/stores/tasks";

export function useTaskItemId(target: TaskTarget): string | null | undefined {
  const [found, setFound] = useState<{ readonly ref: string; readonly itemId: string | null }>();
  const ref = "task_ref" in target ? target.task_ref : null;
  const loaded = useTaskStore((state) => loadedTaskIn(state, target)?.item_id);
  useSubscription(() => {
    if (ref === null) return;
    let current = true;
    const settle = (itemId: string | null) => {
      if (current) setFound({ ref, itemId });
    };
    const look = () => {
      taskItemIdOf({ task_ref: ref }).then(
        (itemId) => settle(itemId ?? null),
        () => {
          if (serviceNotReady())
            retryWhenServiceReady({ key: `task-ref:${ref}`, retry: look, failed: () => undefined });
        }
      );
    };
    look();
    return () => {
      current = false;
    };
  }, [ref]);
  if ("item_id" in target) return target.item_id;
  if (loaded !== undefined) return loaded;
  return found?.ref === target.task_ref ? found.itemId : undefined;
}
