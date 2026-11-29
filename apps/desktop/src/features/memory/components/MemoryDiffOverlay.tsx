import { diffWordsWithSpace, parsePatch } from "diff";
import { useMemo, useState } from "react";
import { readPageEditPatch } from "@/api/memoryPageEdits";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { InlineError } from "@/components/ui/InlineError";
import { Skeleton } from "@/components/ui/Skeleton";
import { sharedWordCount, wordCount } from "@/components/ui/diffReviewTypes";
import {
  pageEditRestore,
  pageEditStat,
  type PageEditEvent
} from "@/features/memory/lib/memoryModel";
import { useActorWords } from "@/features/memory/hooks/useActorWords";
import { LOAD_PHASE } from "@/lib/data/loadView";
import { formatMessageTime } from "@/lib/format/format";
import { userErrorText } from "@/lib/format/userErrorText";
import { useExitDeadline } from "@/lib/motion/presence";
import { MOTION } from "@/lib/motion/tokens";
import { useAsyncWork } from "@/lib/react/useAsyncWork";

type DiffKind = "add" | "del" | "ctx" | "hunk";
interface DiffLine {
  kind: DiffKind;
  marker: string;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  segments?: { text: string; changed: boolean }[];
}

function applyWordDiff(removed: DiffLine[], added: DiffLine[]): void {
  let nextAdd = 0;
  for (const before of removed) {
    let best = -1;
    let bestScore = 0.34;
    for (let j = nextAdd; j < added.length; j += 1) {
      const cand = added[j];
      if (!cand) continue;
      const maxW = Math.max(wordCount(before.text), wordCount(cand.text));
      let score = 0;
      if (before.text === cand.text) score = 1;
      else if (maxW > 0) score = sharedWordCount(before.text, cand.text) / maxW;
      if (score >= bestScore) {
        bestScore = score;
        best = j;
        if (score === 1) break;
      }
    }
    const after = best >= 0 ? added[best] : undefined;
    if (!after) continue;
    nextAdd = best + 1;
    if (before.text.length + after.text.length > 4000) continue;
    const parts = diffWordsWithSpace(before.text, after.text);
    before.segments = parts
      .filter((p) => !p.added)
      .map((p) => ({ text: p.value, changed: Boolean(p.removed) }));
    after.segments = parts
      .filter((p) => !p.removed)
      .map((p) => ({ text: p.value, changed: Boolean(p.added) }));
  }
}

function buildDiffLines(patch: string): DiffLine[] {
  const out: DiffLine[] = [];
  for (const file of parsePatch(patch)) {
    for (const h of file.hunks) {
      out.push({
        kind: "hunk",
        marker: "",
        text: `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`,
        oldLine: null,
        newLine: null
      });
      let oldL = h.oldStart;
      let newL = h.newStart;
      for (let i = 0; i < h.lines.length;) {
        const line = h.lines[i] ?? "";
        if (line.startsWith("\\")) {
          i += 1;
        } else if (line.startsWith("-")) {
          const del: DiffLine[] = [];
          const add: DiffLine[] = [];
          while (h.lines[i]?.startsWith("-")) {
            del.push({
              kind: "del",
              marker: "-",
              text: (h.lines[i] ?? "").slice(1),
              oldLine: oldL++,
              newLine: null
            });
            i += 1;
          }
          while (h.lines[i]?.startsWith("+")) {
            add.push({
              kind: "add",
              marker: "+",
              text: (h.lines[i] ?? "").slice(1),
              oldLine: null,
              newLine: newL++
            });
            i += 1;
          }
          applyWordDiff(del, add);
          out.push(...del, ...add);
        } else if (line.startsWith("+")) {
          out.push({
            kind: "add",
            marker: "+",
            text: line.slice(1),
            oldLine: null,
            newLine: newL++
          });
          i += 1;
        } else {
          out.push({
            kind: "ctx",
            marker: " ",
            text: line.startsWith(" ") ? line.slice(1) : line,
            oldLine: oldL++,
            newLine: newL++
          });
          i += 1;
        }
      }
    }
  }
  return out;
}

const ROW_STYLE: Record<DiffKind, [string, string]> = {
  ctx: ["text-muted", ""],
  add: ["bg-[var(--success-bg)]", "bg-[var(--success-line)]"],
  del: ["bg-[var(--danger-bg)]", "bg-[var(--danger-line)]"],
  hunk: [
    "text-[color:var(--accent-ink)] bg-[color-mix(in_oklab,var(--accent)_8%,var(--paper))]",
    ""
  ]
};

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
  const actorWords = useActorWords();
  const [loaded, setLoaded] = useState<
    | { kind: "ready"; event: PageEditEvent; patch: string }
    | { kind: "error"; event: PageEditEvent; message: string }
  >();
  let patch: string | undefined;
  if (event.diff.kind === "inline") patch = event.diff.patch;
  else if (loaded?.event === event && loaded.kind === LOAD_PHASE.ready) patch = loaded.patch;
  const patchError =
    loaded?.event === event && loaded.kind === LOAD_PHASE.error ? loaded.message : undefined;
  const lines = useMemo(() => (patch === undefined ? [] : buildDiffLines(patch)), [patch]);

  useAsyncWork(
    (signal) => {
      if (!open || event.diff.kind === "inline") return;
      void readPageEditPatch(event, signal).then(
        (next) => {
          if (!signal.aborted) setLoaded({ kind: "ready", event, patch: next });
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

  const requestClose = () => onOpenChange(false);
  const title = (path.split("/").at(-1)?.replace(/\.md$/i, "") || path).replace(/[-_]+/g, " ");
  const restoreSide = onRestore == null ? null : pageEditRestore(event);
  let restoreLabel = "Restore this version";
  if (restorePending) restoreLabel = "Restoring…";
  else if (restoreSide === "before") restoreLabel = "Undo this change";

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
            {formatMessageTime(Date.parse(event.occurredAt))}, {actorWords(event.actor)} /{" "}
            <b>{title}</b>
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
              {restoreLabel}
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
          const [rowClass, numClass] = ROW_STYLE[line.kind];
          const numCell = `py-1 px-2 border-r border-[color-mix(in_oklab,var(--line)_80%,transparent)] text-muted text-right select-none ${numClass}`;
          const wordClass = `rounded-hair ${line.kind === "add" ? "bg-[var(--success-line)]" : "bg-[var(--danger-line)]"}`;
          return (
            <div
              key={index}
              className={`w-max min-w-full grid grid-cols-[3rem_3rem_1.5rem_max-content] type-[var(--text-label)/1.55_var(--mono)] ${rowClass}`}
            >
              <span className={numCell} aria-hidden>
                {line.oldLine ?? ""}
              </span>
              <span className={numCell} aria-hidden>
                {line.newLine ?? ""}
              </span>
              <span className="py-1 px-0 text-muted text-center select-none" aria-hidden>
                {line.marker}
              </span>
              <code className="min-w-0 py-1 pr-3 pl-1 text-inherit type-[inherit] whitespace-pre">
                {line.segments?.map((seg, i) => (
                  <span key={i} className={seg.changed ? wordClass : undefined}>
                    {seg.text}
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
