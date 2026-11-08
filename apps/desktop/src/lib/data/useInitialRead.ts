import { useEffect, useState } from "react";

export function useInitialRead(key: string | null, read?: () => Promise<void>): boolean {
  const [visit, setVisit] = useState({ key, completed: false });
  if (visit.key !== key) setVisit({ key, completed: false });
  useEffect(() => {
    if (key === null || read === undefined) return;
    let active = true;
    void read().then(
      () => {
        if (active)
          setVisit((current) => (current.key === key ? { key, completed: true } : current));
      },
      () => {}
    );
    return () => {
      active = false;
    };
  }, [key, read]);
  return key === null || (visit.key === key && visit.completed);
}
