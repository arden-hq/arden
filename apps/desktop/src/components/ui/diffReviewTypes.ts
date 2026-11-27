import { diffArrays } from "diff";

export interface DiffReviewFile {
  path: string;
  content: string;
}

export const DIFF_REVIEW_LAYOUT = { split: "split", stacked: "stacked" } as const;
export type DiffReviewLayout = (typeof DIFF_REVIEW_LAYOUT)[keyof typeof DIFF_REVIEW_LAYOUT];
export const DIFF_REVIEW_MODE = { rendered: "rendered", raw: "raw" } as const;
export type DiffReviewMode = (typeof DIFF_REVIEW_MODE)[keyof typeof DIFF_REVIEW_MODE];

export interface RawDiffRendererProps {
  before: DiffReviewFile;
  after: DiffReviewFile;
  rawPatch?: string | undefined;
  layout: DiffReviewLayout;
  reducedMotion?: boolean | undefined;
  bare?: boolean | undefined;
  fileHeader?: boolean | undefined;
}

export interface DiffReviewProps {
  before: DiffReviewFile;
  after: DiffReviewFile;
  onApply?: () => void;
  onCancel?: () => void;
  applyLabel?: string;
  cancelLabel?: string;
  applyDisabled?: boolean;
  layout?: DiffReviewLayout;
  modes?: readonly DiffReviewMode[];
  initialMode?: DiffReviewMode;
  mode?: DiffReviewMode;
  onModeChange?: (mode: DiffReviewMode) => void;
  reducedMotion?: boolean;
  hideFooter?: boolean;
  interactionDisabled?: boolean;
  rawPatch?: string;
  bare?: boolean;
  fileHeader?: boolean;
}

export interface UnifiedPatchHunk {
  before: string;
  after: string;
  changed: number;
}

export function parseUnifiedPatch(patch: string): UnifiedPatchHunk[] {
  const hunks: UnifiedPatchHunk[] = [];
  let before: string[] = [];
  let after: string[] = [];
  let added = 0;
  let removed = 0;
  let open = false;
  const close = () => {
    if (open) {
      hunks.push({
        before: before.join("\n"),
        after: after.join("\n"),
        changed: Math.max(added, removed)
      });
    }
    open = false;
  };
  for (const line of patch.split("\n")) {
    if (line.startsWith("@@")) {
      close();
      before = [];
      after = [];
      added = 0;
      removed = 0;
      open = true;
      continue;
    }
    if (!open || line === "" || line.startsWith("\\")) continue;
    const text = line.slice(1);
    if (line.startsWith("+")) {
      after.push(text);
      added += 1;
    } else if (line.startsWith("-")) {
      before.push(text);
      removed += 1;
    } else if (line.startsWith(" ")) {
      before.push(text);
      after.push(text);
    }
  }
  close();
  return hunks;
}

export interface PatchLine {
  kind: PatchLineKind;
  text: string;
}

export const PATCH_LINE_KIND = {
  hunk: "hunk",
  added: "added",
  removed: "removed",
  context: "context"
} as const;
type PatchLineKind = (typeof PATCH_LINE_KIND)[keyof typeof PATCH_LINE_KIND];

export function patchLines(patch: string): PatchLine[] {
  const lines: PatchLine[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  for (const text of patch.split("\n")) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const counts = hunkCounts(text);
      if (counts) {
        [oldLeft, newLeft] = counts;
        lines.push({ kind: "hunk", text });
      }
      continue;
    }
    if (text.startsWith("\\")) continue;
    if (text.startsWith("+")) {
      newLeft -= 1;
      lines.push({ kind: "added", text });
    } else if (text.startsWith("-")) {
      oldLeft -= 1;
      lines.push({ kind: "removed", text });
    } else {
      oldLeft -= 1;
      newLeft -= 1;
      lines.push({ kind: "context", text });
    }
  }
  while (lines.at(-1)?.kind === PATCH_LINE_KIND.context && lines.at(-1)?.text === "") lines.pop();
  return lines;
}

function hunkCounts(text: string): [number, number] | undefined {
  if (!text.startsWith("@@")) return undefined;
  const match = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text);
  if (!match) return [Infinity, Infinity];
  return [Number(match[1] ?? 1), Number(match[2] ?? 1)];
}

export interface DiffLineGroup {
  id: string;
  kind: DiffLineGroupKind;
  beforeStart: number;
  afterStart: number;
  beforeLines: string[];
  afterLines: string[];
}

export const DIFF_LINE_GROUP_KIND = { common: "common", changed: "changed" } as const;
type DiffLineGroupKind = (typeof DIFF_LINE_GROUP_KIND)[keyof typeof DIFF_LINE_GROUP_KIND];

function lines(content: string): string[] {
  return content === "" ? [] : content.split("\n");
}

const COMPARISON_BUDGET = 4_000_000;

export function buildDiffLineGroups(before: string, after: string): DiffLineGroup[] {
  const beforeLines = lines(before);
  const afterLines = lines(after);
  let prefix = 0;
  while (
    prefix < beforeLines.length &&
    prefix < afterLines.length &&
    beforeLines[prefix] === afterLines[prefix]
  )
    prefix += 1;
  let suffix = 0;
  while (
    suffix < beforeLines.length - prefix &&
    suffix < afterLines.length - prefix &&
    beforeLines[beforeLines.length - suffix - 1] === afterLines[afterLines.length - suffix - 1]
  )
    suffix += 1;

  const beforeMiddle = beforeLines.slice(prefix, beforeLines.length - suffix);
  const afterMiddle = afterLines.slice(prefix, afterLines.length - suffix);
  const changes =
    beforeMiddle.length * afterMiddle.length <= COMPARISON_BUDGET
      ? diffArrays(beforeMiddle, afterMiddle, { maxEditLength: 2_000, timeout: 50 })
      : undefined;
  const groups: DiffLineGroup[] = [];
  let beforeIndex = 0;
  let afterIndex = 0;
  const append = (kind: DiffLineGroup["kind"], removed: string[], added: string[]): void => {
    if (removed.length === 0 && added.length === 0) return;
    const previous = groups.at(-1);
    if (previous?.kind === kind) {
      previous.beforeLines = previous.beforeLines.concat(removed);
      previous.afterLines = previous.afterLines.concat(added);
    } else {
      groups.push({
        id: `${kind}-${groups.length}`,
        kind,
        beforeStart: beforeIndex,
        afterStart: afterIndex,
        beforeLines: [...removed],
        afterLines: [...added]
      });
    }
    beforeIndex += removed.length;
    afterIndex += added.length;
  };
  append("common", beforeLines.slice(0, prefix), afterLines.slice(0, prefix));
  if (changes === undefined) {
    append("changed", beforeMiddle, afterMiddle);
  } else {
    for (const change of changes) {
      append(
        change.added || change.removed ? "changed" : "common",
        change.added ? [] : change.value,
        change.removed ? [] : change.value
      );
    }
  }
  append(
    "common",
    beforeLines.slice(beforeLines.length - suffix),
    afterLines.slice(afterLines.length - suffix)
  );
  return groups;
}

export function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

export function changedRun(
  line: string,
  otherLine: string
): { head: string; changed: string; tail: string } {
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

export function sharedWordCount(line: string, otherLine: string): number {
  const run = changedRun(line, otherLine);
  return wordCount(run.head) + wordCount(run.tail);
}
