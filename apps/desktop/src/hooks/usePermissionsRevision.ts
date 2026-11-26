import { useState } from "react";
import { onPermissionsChanged } from "@/api/permissions";
import { useSubscription } from "@/lib/react/useSubscription";

export function usePermissionsRevision(): number {
  const [revision, setRevision] = useState(0);
  useSubscription(() => onPermissionsChanged(() => setRevision((current) => current + 1)), []);
  return revision;
}
