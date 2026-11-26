import type { ReactNode } from "react";
import { DiffMark } from "@/components/ui/DiffMark";
import { WORD_DIFF_CHANGE, type WordDiffChange } from "@/components/ui/DiffMarkValues";

export function wordDiffMarks(
  line: string,
  otherLine: string,
  change: WordDiffChange,
  markClassName?: string
): ReactNode[] {
  const run = changedRun(line, otherLine);
  return [run.head, diffMark("change", run.changed, change, markClassName), run.tail];
}

export function mergedWordDiff(before: string, after: string, markClassName?: string): ReactNode[] {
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

export function sharedWordCount(line: string, otherLine: string): number {
  const run = changedRun(line, otherLine);
  return wordCount(run.head) + wordCount(run.tail);
}

export function wordCount(text: string): number {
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
      {text || (change === WORD_DIFF_CHANGE.added ? "Added line" : "Removed line")}
    </DiffMark>
  );
}
