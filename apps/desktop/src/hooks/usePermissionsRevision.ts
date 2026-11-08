import { useEffect, useState } from "react";
import { onPermissionsChanged } from "@/api/permissions";

export function usePermissionsRevision(): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => onPermissionsChanged(() => setRevision((current) => current + 1)), []);
  return revision;
}
