import { useState } from "react";
import type { StorageBackfill } from "@arden-hq/protocol/storage";
import { getStorageBackfillsApi } from "@/api/storage";
import { usePollLoop } from "@/lib/react/usePollLoop";

const POLL_MS = 5_000;

export function useBackfillLine(): string | undefined {
  const [line, setLine] = useState<string | undefined>(undefined);
  usePollLoop(
    (signal) => () =>
      getStorageBackfillsApi().then(
        ({ backfills }) => {
          if (signal.aborted) return null;
          const next = backfillLine(backfills);
          setLine(next);
          return next === undefined ? null : POLL_MS;
        },
        () => null
      )
  );
  return line;
}

function backfillLine(backfills: ReadonlyArray<StorageBackfill>): string | undefined {
  const running = backfills.filter((backfill) => !backfill.finished);
  if (running.length === 0) return undefined;
  const converted = running.reduce((sum, backfill) => sum + backfill.converted, 0);
  const total = running.reduce((sum, backfill) => sum + backfill.converted + backfill.remaining, 0);
  return total === 0
    ? "Finishing a data update"
    : `Finishing a data update, ${Math.min(99, Math.floor((100 * converted) / total))}%`;
}
