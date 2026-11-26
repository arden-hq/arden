import clsx from "clsx";
import { DiffColumns, DiffPane } from "@/components/layout/DiffLayout";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { parseMarkdownFile } from "@/lib/markdown/frontmatter";
import { wordDiffMarks } from "@/components/ui/wordDiffMarks";
import {
  buildDiffLineGroups,
  type DiffReviewFile,
  type DiffReviewLayout,
  DIFF_LINE_GROUP_KIND
} from "@/components/ui/diffReviewTypes";
import { WORD_DIFF_CHANGE } from "@/components/ui/DiffMarkValues";
import { RELATIVE_SIDE, type RelativeSide } from "@/lib/relativeSide";

interface ChangedPair {
  before: string;
  after: string;
}

function changedPairs(before: string, after: string): ChangedPair[] {
  const pairs: ChangedPair[] = [];
  for (const group of buildDiffLineGroups(before, after)) {
    if (group.kind !== DIFF_LINE_GROUP_KIND.changed) continue;
    const count = Math.max(group.beforeLines.length, group.afterLines.length);
    for (let index = 0; index < count && pairs.length < 4; index += 1) {
      const beforeLine = group.beforeLines[index] ?? "";
      const afterLine = group.afterLines[index] ?? "";
      if (beforeLine || afterLine) pairs.push({ before: beforeLine, after: afterLine });
    }
    if (pairs.length === 4) break;
  }
  return pairs;
}

function ChangeSummary({ side, pairs }: { side: RelativeSide; pairs: ChangedPair[] }) {
  if (pairs.length === 0) return null;
  const change = side === RELATIVE_SIDE.before ? WORD_DIFF_CHANGE.removed : WORD_DIFF_CHANGE.added;
  return (
    <div
      aria-label={side === RELATIVE_SIDE.before ? "Removed wording" : "Added wording"}
      className={clsx(
        "diff-layout__summary border-l-2 text-xs leading-relaxed text-muted",
        change === WORD_DIFF_CHANGE.added ? "border-ok/70" : "border-bad/60"
      )}
    >
      {pairs.map((pair, index) => (
        <div key={`${side}:${index}`} className="break-words">
          {wordDiffMarks(
            side === RELATIVE_SIDE.before ? pair.before : pair.after,
            side === RELATIVE_SIDE.before ? pair.after : pair.before,
            change,
            "font-mono text-xs"
          )}
        </div>
      ))}
    </div>
  );
}

function Version({
  side,
  file,
  pairs
}: {
  side: RelativeSide;
  file: DiffReviewFile;
  pairs: ChangedPair[];
}) {
  const label = side === RELATIVE_SIDE.before ? "Before changes" : "After changes";
  return (
    <DiffPane
      label={label}
      heading={side === RELATIVE_SIDE.before ? "Before" : "After"}
      summary={pairs.length > 0 && <ChangeSummary side={side} pairs={pairs} />}
    >
      <MarkdownDocument content={file.content} className="typeset-compact" />
    </DiffPane>
  );
}

export function RenderedProseDiff({
  before,
  after,
  layout,
  reducedMotion = false
}: {
  before: DiffReviewFile;
  after: DiffReviewFile;
  layout: DiffReviewLayout;
  reducedMotion?: boolean;
}): React.JSX.Element {
  const pairs = changedPairs(
    parseMarkdownFile(before.content).body,
    parseMarkdownFile(after.content).body
  );
  return (
    <DiffColumns layout={layout} reducedMotion={reducedMotion}>
      <Version side="before" file={before} pairs={pairs} />
      <Version side="after" file={after} pairs={pairs} />
    </DiffColumns>
  );
}
