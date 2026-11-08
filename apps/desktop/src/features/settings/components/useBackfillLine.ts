import { useEffect, useState } from "react";
import type { StorageBackfill } from "@arden-hq/protocol/storage";
import { getStorageBackfillsApi } from "@/api/storage";

const POLL_MS = 5_000;

export function useBackfillLine(): string | undefined {
  const [line, setLine] = useState<string | undefined>(undefined);
  useEffect(() => {
    let timer: number | undefined;
    let live = true;
    const read = (): void => {
      void getStorageBackfillsApi().then(
        ({ backfills }) => {
          if (!live) return;
          const next = backfillLine(backfills);
          setLine(next);
          if (next !== undefined) timer = window.setTimeout(read, POLL_MS);
        },
        () => undefined
      );
    };
    read();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, []);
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
