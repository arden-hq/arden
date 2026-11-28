import { useState } from "react";
import { taskItemIdOf } from "@/actions/linkRecords";
import type { TaskTarget } from "@/lib/navigation/appDestination";
import { useSubscription } from "@/lib/react/useSubscription";

export function useTaskItemId(target: TaskTarget): string | null | undefined {
  const [found, setFound] = useState<{ readonly ref: string; readonly itemId: string | null }>();
  const ref = "task_ref" in target ? target.task_ref : null;
  useSubscription(() => {
    if (ref === null) return;
    let current = true;
    const settle = (itemId: string | null) => {
      if (current) setFound({ ref, itemId });
    };
    taskItemIdOf({ task_ref: ref }).then(
      (itemId) => settle(itemId ?? null),
      () => settle(null)
    );
    return () => {
      current = false;
    };
  }, [ref]);
  if ("item_id" in target) return target.item_id;
  return found?.ref === target.task_ref ? found.itemId : undefined;
}
