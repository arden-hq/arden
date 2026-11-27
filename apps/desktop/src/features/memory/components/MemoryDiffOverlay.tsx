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
  const patch = event.diff.kind === "inline" ? event.diff.patch : loadedPatch;
  const patchError =
    loaded?.event === event && loaded.kind === LOAD_PHASE.error ? loaded.message : undefined;
  const lines = useMemo(() => (patch === undefined ? [] : diffLines(patch)), [patch]);
  useAsyncWork(
    (signal) => {
      if (!open || event.diff.kind === "inline") return;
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
  const restoreLabel = restoreSide === "before" ? "Undo this change" : "Restore this version";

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
        className="text-ink-soft overflow-x-auto"
        data-bleed=""
        aria-busy={restorePending || (patch === undefined && !patchError) || undefined}
      >
        {patchError && <InlineError>{patchError}</InlineError>}
        {!patchError && patch === undefined && <Skeleton height="12rem" />}
        {lines.map((line, index) => {
          let rowClass = "text-ink-soft";
          let numClass = "";
          if (line.kind === "ctx") rowClass = "text-muted";
          else if (line.kind === "add") {
            rowClass = "bg-[var(--success-bg)]";
            numClass = "bg-[var(--success-line)]";
          } else if (line.kind === "del") {
            rowClass = "bg-[var(--danger-bg)]";
            numClass = "bg-[var(--danger-line)]";
          } else if (line.kind === "hunk") {
            rowClass =
              "text-[var(--accent-ink)] bg-[color-mix(in_oklab,var(--accent)_8%,var(--paper))]";
          }
          const wordClass =
            line.kind === "add"
              ? "rounded-hair bg-[var(--success-line)]"
              : "rounded-hair bg-[var(--danger-line)]";
          return (
            <div
              key={index}
              className={`w-max min-w-full grid grid-cols-[3rem_3rem_1.5rem_max-content] [font:var(--text-label)/1.55_var(--mono)] ${rowClass}`}
            >
              <span
                className={`py-1 px-2 border-r border-[color-mix(in_oklab,var(--line)_80%,transparent)] text-muted text-right select-none ${numClass}`}
                aria-hidden
              >
                {line.oldLine ?? ""}
              </span>
              <span
                className={`py-1 px-2 border-r border-[color-mix(in_oklab,var(--line)_80%,transparent)] text-muted text-right select-none ${numClass}`}
                aria-hidden
              >
                {line.newLine ?? ""}
              </span>
              <span className="py-1 px-0 text-muted text-center select-none" aria-hidden>
                {line.marker}
              </span>
              <code className="min-w-0 py-1 pr-3 pl-1 text-inherit [font:inherit] whitespace-pre">
                {line.segments?.map((segment, segmentIndex) => (
                  <span key={segmentIndex} className={segment.changed ? wordClass : undefined}>
                    {segment.text}
                  </span>
                )) ??
                  (line.text || " ")}
              </code>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
