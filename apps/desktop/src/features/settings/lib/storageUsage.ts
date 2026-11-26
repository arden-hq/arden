import type { StorageCleanupAction } from "@arden-hq/protocol/storage";
import { useState } from "react";
import { countOf, formatBytes, listWords } from "@arden-hq/std/count";
import { useVisibilityPoll } from "@/lib/react/useVisibilityPoll";

const CLEANUP_ACTION = {
  archived: "delete_archived_session",
  inactive: "delete_inactive_session"
} as const;

const goesWith = (action: StorageCleanupAction): string => {
  const parts = [
    ...(action.agents > 0 ? [countOf(action.agents, "agent")] : []),
    ...(action.sideChats > 0 ? [countOf(action.sideChats, "side chat")] : [])
  ];
  return parts.length === 0 ? "" : ` with ${listWords(parts)}`;
};

export const actionLine = (action: StorageCleanupAction): string => {
  switch (action.kind) {
    case CLEANUP_ACTION.archived:
      return `Archived chat${goesWith(action)}, ${formatBytes(action.sizeBytes)}`;
    case CLEANUP_ACTION.inactive:
      return `Unused chat${goesWith(action)}, ${formatBytes(action.sizeBytes)}`;
  }
};

export function measuredLine({
  measuring,
  checkedAt,
  now
}: {
  measuring: boolean;
  checkedAt: string | undefined;
  now: number;
}): string {
  if (checkedAt === undefined) return measuring ? "Measuring…" : "";
  const ago = measuredAgo(checkedAt, now);
  return measuring ? `Measuring… last measured ${ago}` : `Measured ${ago}`;
}

function measuredAgo(checkedAt: string, now: number): string {
  const at = new Date(checkedAt).getTime();
  if (Number.isNaN(at)) return "just now";
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useVisibilityPoll(() => setNow(Date.now()), 30_000, { runNow: false });
  return now;
}
