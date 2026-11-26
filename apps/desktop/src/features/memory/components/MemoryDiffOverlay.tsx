import { useCallback, useMemo, useState } from "react";
import { useAsyncWork } from "@/lib/react/useAsyncWork";
import { Skeleton } from "@/components/ui/Skeleton";
import { readPageEditPatch } from "@/api/memoryPageEdits";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { MOTION } from "@/lib/motion/tokens";
import type { PageEditEvent } from "@/features/memory/lib/notebookTypes";
import { useExitDeadline } from "@/lib/motion/presence";
import { userErrorText } from "@/lib/format/userErrorText";
import { formatMessageTime } from "@/lib/format/format";
import { InlineError } from "@/components/ui/InlineError";
import { diffLines, pageEditRestore, pageEditStat } from "@/features/memory/components/memoryDiff";
import { PAGE_EDIT_EVENT_DIFF_KIND } from "@/api/memoryArtifactTypes";
import { WIKI_RESTORE_SIDE } from "@/lib/protocolValues/wiki";
import { LOAD_PHASE } from "@/lib/data/loadView";

type PatchLoad =
  | { kind: "ready"; event: PageEditEvent; patch: string }
  | { kind: "error"; event: PageEditEvent; message: string };

export function MemoryDiffOverlay({
  event,
  path,
  open,
  onOpenChange,
  onExitComplete,
  restorePending = false,
  restoreError = null,
  onRestore
}: {
  event: PageEditEvent;
  path: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onExitComplete: () => void;
  restorePending?: boolean;
  restoreError?: string | null;
  onRestore?: (() => void) | undefined;
}): React.JSX.Element {
  const exit = useExitDeadline(open, !open, MOTION.base, onExitComplete);
  const [loaded, setLoaded] = useState<PatchLoad>();
  const loadedPatch =
    loaded?.event === event && loaded.kind === LOAD_PHASE.ready ? loaded.patch : undefined;
  const patch =
    event.diff.kind === PAGE_EDIT_EVENT_DIFF_KIND.inline ? event.diff.patch : loadedPatch;
  const patchError =
    loaded?.event === event && loaded.kind === LOAD_PHASE.error ? loaded.message : undefined;
  const lines = useMemo(() => (patch === undefined ? [] : diffLines(patch)), [patch]);
  useAsyncWork(
    (signal) => {
      if (!open || event.diff.kind === PAGE_EDIT_EVENT_DIFF_KIND.inline) return;
      void readPageEditPatch(event, signal).then(
        (patch) => {
          if (!signal.aborted) setLoaded({ kind: "ready", event, patch });
        },
        (error: unknown) => {
          if (!signal.aborted)
            setLoaded({
              kind: "error",
              event,
              message: userErrorText(error, "Could not load this change.")
            });
        }
      );
    },
    [event, open]
  );
  const requestClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  const when = formatMessageTime(Date.parse(event.occurredAt));
  const title = (path.split("/").at(-1)?.replace(/\.md$/i, "") || path).replace(/[-_]+/g, " ");
  const restoreSide = onRestore == null ? null : pageEditRestore(event);
  const restoreLabel =
    restoreSide === WIKI_RESTORE_SIDE.before ? "Undo this change" : "Restore this version";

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
      footerStart={restoreError && <InlineError>{restoreError}</InlineError>}
      footer={
        <>
          <Button variant="quiet" size="md" onClick={requestClose}>
            Close
          </Button>
          {restoreSide && (
            <Button variant="primary" size="md" disabled={restorePending} onClick={onRestore}>
              {restorePending ? "Restoring…" : restoreLabel}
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
