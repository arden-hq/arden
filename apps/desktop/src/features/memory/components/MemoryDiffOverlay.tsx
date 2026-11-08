import { useCallback, useEffect, useMemo, useState } from "react";
import { Skeleton } from "@/components/ui/Skeleton";
import { readPageEditPatch } from "@/api/memoryArtifacts";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { MOTION } from "@/lib/motion/tokens";
import type { PageEditEvent } from "@/features/memory/lib/notebookTypes";
import { useExitDeadline } from "@/lib/motion/presence";
import { userErrorText } from "@/lib/format/userErrorText";
import { formatMessageTime } from "@/lib/format/format";
import { NoticeSlot } from "@/components/layout/NoticeSlot";
import { InlineError } from "@/components/ui/InlineError";
import {
  canRestorePageEdit,
  diffLines,
  pageEditStat
} from "@/features/memory/components/memoryDiff";

type PatchLoad =
  | { kind: "ready"; event: PageEditEvent; patch: string }
  | { kind: "error"; event: PageEditEvent; message: string };

export function MemoryDiffOverlay({
  event,
  path,
  open,
  onOpenChange,
  onExitComplete,
  currentPageVersion = null,
  restorePending = false,
  restoreError = null,
  onRestore
}: {
  event: PageEditEvent;
  path: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExitComplete: () => void;
  currentPageVersion?: string | null;
  restorePending?: boolean;
  restoreError?: string | null;
  onRestore?: (() => void) | undefined;
}) {
  const exit = useExitDeadline(open, !open, MOTION.base, onExitComplete);
  const [loaded, setLoaded] = useState<PatchLoad>();
  const loadedPatch = loaded?.event === event && loaded.kind === "ready" ? loaded.patch : undefined;
  const patch = event.diff.kind === "inline" ? event.diff.patch : loadedPatch;
  const patchError =
    loaded?.event === event && loaded.kind === "error" ? loaded.message : undefined;
  const lines = useMemo(() => (patch === undefined ? [] : diffLines(patch)), [patch]);
  useEffect(() => {
    if (!open || event.diff.kind === "inline") return;
    const controller = new AbortController();
    void readPageEditPatch(event, controller.signal).then(
      (patch) => {
        if (!controller.signal.aborted) setLoaded({ kind: "ready", event, patch });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({
            kind: "error",
            event,
            message: userErrorText(error, "Could not load this change.")
          });
      }
    );
    return () => controller.abort();
  }, [event, open]);
  const requestClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const when = formatMessageTime(Date.parse(event.occurredAt));
  const title = (path.split("/").at(-1)?.replace(/\.md$/i, "") || path).replace(/[-_]+/g, " ");
  const restoreEligible = onRestore != null && canRestorePageEdit(event, currentPageVersion);

  return (
    <Dialog
      open={open}
      onClose={requestClose}
      onExited={exit.onExitComplete}
      size="xl"
      fullHeight
      ariaLabel="Page edit diff"
      elevated
      dismissTransientsOnOpen={false}
      header={{
        title: (
          <span title={path}>
            {when}, {event.actor} / <b>{title}</b>
            {event.reason ? <>, {event.reason}</> : null}
          </span>
        ),
        meta: pageEditStat(event),
        closeLabel: "Close page edit diff"
      }}
      footer={
        <>
          {restoreError && (
            <NoticeSlot kind="action-start">
              <InlineError>{restoreError}</InlineError>
            </NoticeSlot>
          )}
          <Button variant="quiet" size="md" onClick={requestClose}>
            Close
          </Button>
          {restoreEligible && (
            <Button variant="primary" size="md" disabled={restorePending} onClick={onRestore}>
              {restorePending ? "Restoring…" : "Restore"}
            </Button>
          )}
        </>
      }
    >
      <div
        className="memory-diff-overlay mw-dv-body"
        data-bleed=""
        aria-busy={restorePending || (patch === undefined && !patchError) || undefined}
      >
        {patchError && <InlineError>{patchError}</InlineError>}
        {!patchError && patch === undefined && <Skeleton height="12rem" />}
        {lines.map((line, index) => (
          <div key={index} className={`dl ${line.kind}`}>
            <span className="mw-dv-line-number mw-dv-line-old" aria-hidden>
              {line.oldLine ?? ""}
            </span>
            <span className="mw-dv-line-number mw-dv-line-new" aria-hidden>
              {line.newLine ?? ""}
            </span>
            <span className="mw-dv-marker" aria-hidden>
              {line.marker}
            </span>
            <code className="mw-dv-code">
              {line.segments?.map((segment, segmentIndex) => (
                <span
                  key={segmentIndex}
                  className={segment.changed ? `mw-dv-word-${line.kind}` : undefined}
                >
                  {segment.text}
                </span>
              )) ??
                (line.text || " ")}
            </code>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
