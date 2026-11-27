import { type ReactNode, useMemo } from "react";
import clsx from "clsx";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { CodeWell } from "@/components/ui/CodeWell";
import {
  buildDiffLineGroups,
  parseUnifiedPatch,
  DIFF_LINE_GROUP_KIND
} from "@/components/ui/diffReviewTypes";

export type WordDiffChange = "added" | "removed";

function DiffMark({
  change,
  className,
  children
}: {
  change: WordDiffChange;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <mark
      data-change={change}
      className={clsx(
        "rounded-mark px-0.5 text-inherit",
        change === "added" ? "bg-ok-soft" : "bg-bad-soft line-through decoration-bad/50",
        className
      )}
    >
      {children}
    </mark>
  );
}

export function WordDiffMarks({
  line,
  otherLine = "",
  change,
  markClassName
}: {
  line: string;
  otherLine?: string;
  change: WordDiffChange;
  markClassName?: string | undefined;
}): React.JSX.Element {
  const run = changedRun(line, otherLine);
  return (
    <>
      {run.head}
      {diffMark("change", run.changed, change, markClassName)}
      {run.tail}
    </>
  );
}

function wordDiffMarks(
  line: string,
  otherLine: string,
  change: WordDiffChange,
  markClassName?: string
): ReactNode[] {
  const run = changedRun(line, otherLine);
  return [run.head, diffMark("change", run.changed, change, markClassName), run.tail];
}

function mergedWordDiff(before: string, after: string, markClassName?: string): ReactNode[] {
  const removed = changedRun(before, after);
  const added = changedRun(after, before);
  return [
    removed.head,
    removed.changed === "" ? null : diffMark("removed", removed.changed, "removed", markClassName),
    removed.changed !== "" && added.changed !== "" ? " " : null,
    added.changed === "" ? null : diffMark("added", added.changed, "added", markClassName),
    added.tail
  ];
}

function sharedWordCount(line: string, otherLine: string): number {
  const run = changedRun(line, otherLine);
  return wordCount(run.head) + wordCount(run.tail);
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

function changedRun(line: string, otherLine: string) {
  const words = line.split(/(\s+)/);
  const other = otherLine.split(/(\s+)/);
  let prefix = 0;
  while (prefix < words.length && prefix < other.length && words[prefix] === other[prefix])
    prefix += 1;
  let suffix = 0;
  while (
    suffix < words.length - prefix &&
    suffix < other.length - prefix &&
    words[words.length - suffix - 1] === other[other.length - suffix - 1]
  )
    suffix += 1;
  const end = words.length - suffix;
  return {
    head: words.slice(0, prefix).join(""),
    changed: words.slice(prefix, end).join(""),
    tail: words.slice(end).join("")
  };
}

function diffMark(key: string, text: string, change: WordDiffChange, markClassName?: string) {
  return (
    <DiffMark key={key} change={change} className={markClassName}>
      {text || (change === "added" ? "Added line" : "Removed line")}
    </DiffMark>
  );
}

function HiddenLinesNote({ hidden }: { hidden: number }) {
  if (hidden <= 0) return null;
  return (
    <p className="text-xs text-muted">
      … {hidden} more {hidden === 1 ? "line" : "lines"}
    </p>
  );
}

interface HunkRow {
  key: string;
  change?: WordDiffChange;
  line: string;
  other: string;
}

function hunkRows(patch: string, maxRows: number) {
  const worded = hunkRowsOf(patch, maxRows, true);
  return worded.changed ? worded : hunkRowsOf(patch, maxRows, false);
}

function hunkRowsOf(
  patch: string,
  maxRows: number,
  skipBlank: boolean
): { rows: HunkRow[]; hidden: number; changed: boolean } {
  const shown = (line: string | undefined): line is string =>
    line !== undefined && (!skipBlank || line.trim() !== "");
  const rows: HunkRow[] = [];
  let total = 0;
  let changed = false;
  for (const [hunkIndex, hunk] of parseUnifiedPatch(patch).entries()) {
    for (const group of buildDiffLineGroups(hunk.before, hunk.after)) {
      if (group.kind === DIFF_LINE_GROUP_KIND.common) {
        for (const [index, line] of group.beforeLines.entries()) {
          if (!shown(line)) continue;
          total += 1;
          if (rows.length < maxRows)
            rows.push({ key: `${hunkIndex}:${group.id}:${index}`, line, other: line });
        }
        continue;
      }
      const count = Math.max(group.beforeLines.length, group.afterLines.length);
      for (let index = 0; index < count; index += 1) {
        const removed = group.beforeLines[index];
        const added = group.afterLines[index];
        if (shown(removed)) {
          total += 1;
          changed = true;
          if (rows.length < maxRows) {
            rows.push({
              key: `${hunkIndex}:${group.id}:-${index}`,
              change: "removed",
              line: removed,
              other: added ?? ""
            });
          }
        }
        if (shown(added)) {
          total += 1;
          changed = true;
          if (rows.length < maxRows) {
            rows.push({
              key: `${hunkIndex}:${group.id}:+${index}`,
              change: "added",
              line: added,
              other: removed ?? ""
            });
          }
        }
      }
    }
  }
  return { rows, hidden: total - rows.length, changed };
}

export function ProseHunkDiff({
  patch,
  maxRows = 9
}: {
  patch: string;
  maxRows?: number;
}): React.JSX.Element {
  const { rows, hidden } = useMemo(() => hunkRows(patch, maxRows), [patch, maxRows]);
  if (rows.length === 0) return <CodeWell>{patch}</CodeWell>;
  return (
    <div
      data-prose-hunk-diff
      className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-house border border-line bg-bg-main/30 p-2 text-sm leading-relaxed text-muted"
    >
      {rows.map((row) => (
        <p
          key={row.key}
          data-change-line={row.change}
          className={clsx("[overflow-wrap:anywhere]", row.change && "text-ink")}
        >
          {row.change ? wordDiffMarks(row.line, row.other, row.change) : row.line}
        </p>
      ))}
      <HiddenLinesNote hidden={hidden} />
    </div>
  );
}

interface TextRow {
  key: string;
  changed: boolean;
  content: ReactNode;
}

function textSections(before: string, after: string): { rewrite: boolean; sections: TextRow[][] } {
  const groups = buildDiffLineGroups(before, after);
  if (!rewritten(groups)) return { rewrite: false, sections: [textRows(groups)] };
  const sides = [sideRows(before, "removed"), sideRows(after, "added")];
  return { rewrite: true, sections: sides.filter((rows) => rows.length > 0) };
}

function textRows(groups: ReturnType<typeof buildDiffLineGroups>): TextRow[] {
  const rows: TextRow[] = [];
  for (const [groupIndex, group] of groups.entries()) {
    if (group.kind === DIFF_LINE_GROUP_KIND.common) {
      const lines = group.afterLines;
      const context = new Set<number>();
      if (groupIndex > 0) context.add(0);
      if (groupIndex < groups.length - 1) context.add(lines.length - 1);
      for (const index of [...context].sort((a, b) => a - b)) {
        const line = lines[index];
        if (line?.trim()) rows.push({ key: `${group.id}:${index}`, changed: false, content: line });
      }
      continue;
    }
    const count = Math.max(group.beforeLines.length, group.afterLines.length);
    for (let index = 0; index < count; index += 1) {
      const removed = group.beforeLines[index];
      const added = group.afterLines[index];
      if (!removed?.trim() && !added?.trim()) continue;
      rows.push({
        key: `${group.id}:${index}`,
        changed: true,
        content: changedLine(removed, added)
      });
    }
  }
  if (rows.some((row) => row.changed)) return rows;
  return blankLineRows(groups);
}

function rewritten(groups: ReturnType<typeof buildDiffLineGroups>): boolean {
  let kept = 0;
  let total = 0;
  for (const group of groups) {
    if (group.kind === DIFF_LINE_GROUP_KIND.common) {
      const words = wordCount(group.afterLines.join(" "));
      kept += words;
      total += words;
      continue;
    }
    total += wordCount(group.afterLines.join(" "));
    const count = Math.min(group.beforeLines.length, group.afterLines.length);
    for (let index = 0; index < count; index += 1)
      kept += sharedWordCount(group.afterLines[index] ?? "", group.beforeLines[index] ?? "");
  }
  return total > 0 && kept * 2 < total;
}

function sideRows(text: string, change: WordDiffChange): TextRow[] {
  return text
    .split("\n")
    .flatMap((line, index) =>
      line.trim()
        ? [{ key: `${change}:${index}`, changed: true, content: wordDiffMarks(line, "", change) }]
        : []
    );
}

function blankLineRows(groups: ReturnType<typeof buildDiffLineGroups>): TextRow[] {
  return groups.flatMap((group) => {
    if (group.kind === DIFF_LINE_GROUP_KIND.common) return [];
    const count = Math.max(group.beforeLines.length, group.afterLines.length);
    return Array.from({ length: count }, (_, index) => ({
      key: `${group.id}:${index}`,
      changed: true,
      content: changedLine(group.beforeLines[index], group.afterLines[index])
    }));
  });
}

function changedLine(removed: string | undefined, added: string | undefined): ReactNode {
  if (removed !== undefined && added !== undefined) return mergedWordDiff(removed, added);
  if (removed !== undefined) return wordDiffMarks(removed, "", "removed");
  return wordDiffMarks(added ?? "", "", "added");
}

function TextRowLines({ rows }: { rows: TextRow[] }) {
  return rows.map((row) => (
    <p key={row.key} className={clsx("[overflow-wrap:anywhere]", row.changed && "text-ink")}>
      {row.content}
    </p>
  ));
}

export function ProseTextDiff({
  before,
  after,
  maxRows = 9
}: {
  before: string;
  after: string;
  maxRows?: number;
}): React.JSX.Element | null {
  const { rewrite, sections } = useMemo(() => textSections(before, after), [before, after]);
  if (sections.every((rows) => rows.length === 0)) return null;
  const [edited] = sections;
  return (
    <div
      data-prose-text-diff
      className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-house border border-line bg-bg-main/30 p-2 text-sm leading-relaxed text-muted"
    >
      {!rewrite && edited ? (
        <>
          <TextRowLines rows={edited.slice(0, maxRows)} />
          <HiddenLinesNote hidden={edited.length - maxRows} />
        </>
      ) : (
        sections.map((rows, index) => (
          <EdgeScroll
            key={index}
            className="grid max-h-48 grid-cols-[minmax(0,1fr)] gap-1 overflow-y-auto [--scroll-edge-start:16px] [--scroll-edge-end:16px]"
          >
            <TextRowLines rows={rows} />
          </EdgeScroll>
        ))
      )}
    </div>
  );
}
