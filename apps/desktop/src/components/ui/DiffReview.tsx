import { Suspense, useState } from "react";
import clsx from "clsx";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { Button } from "@/components/ui/Button";
import { createTabs } from "@/components/ui/Tabs";
import { DiffFileHeader } from "@/components/ui/DiffFileHeader";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { WordDiffMarks } from "@/components/ui/ProseHunkDiff";
import {
  buildDiffLineGroups,
  DIFF_LINE_GROUP_KIND,
  DIFF_REVIEW_MODE,
  type DiffReviewFile,
  type DiffReviewLayout,
  type DiffReviewMode,
  type DiffReviewProps
} from "@/components/ui/diffReviewTypes";
import { DiffColumns, DiffLayout, DiffPane } from "@/components/layout/DiffLayout";
import { parseMarkdownFile } from "@/lib/markdown/frontmatter";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { type RelativeSide } from "@/lib/relativeSide";

const LazyRawDiffRenderer = lazyComponent(() =>
  import("@/components/ui/RawDiffRenderer").then((module) => module.RawDiffRenderer)
);

function prefersReducedMotion() {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && reduceMotion();
}

const { Tabs: ModeTabsList, Tab: ModeTab } = createTabs<DiffReviewMode>();

const MODE_LABEL: Record<DiffReviewMode, string> = { rendered: "Rendered", raw: "Raw Markdown" };

function ModeTabs({
  modes,
  mode,
  onChange,
  disabled
}: {
  modes: readonly DiffReviewMode[];
  mode: DiffReviewMode;
  onChange: (mode: DiffReviewMode) => void;
  disabled: boolean;
}) {
  return (
    <ModeTabsList
      value={mode}
      onChange={(next) => {
        if (!disabled) onChange(next);
      }}
      label="Diff view"
      variant="pill"
    >
      {modes.map((candidate) => (
        <ModeTab key={candidate} value={candidate} disabled={disabled}>
          {MODE_LABEL[candidate]}
        </ModeTab>
      ))}
    </ModeTabsList>
  );
}

export function DiffReview({
  before,
  after,
  onApply,
  onCancel,
  applyLabel = "Apply changes",
  cancelLabel = "Back to edit",
  applyDisabled = false,
  layout = "split",
  modes = ["rendered", "raw"],
  initialMode,
  mode: controlledMode,
  onModeChange,
  reducedMotion,
  hideFooter = false,
  interactionDisabled = false,
  rawPatch,
  bare = false,
  fileHeader = false
}: DiffReviewProps): React.JSX.Element {
  const availableModes = modes.length ? modes : (["rendered"] as const);
  const fallbackMode =
    initialMode && availableModes.includes(initialMode)
      ? initialMode
      : (availableModes[0] ?? "rendered");
  const [localMode, setLocalMode] = useState<DiffReviewMode>(fallbackMode);
  const mode =
    controlledMode && availableModes.includes(controlledMode) ? controlledMode : localMode;
  const reduced = reducedMotion ?? prefersReducedMotion();
  const changeMode = (next: DiffReviewMode) => {
    setLocalMode(next);
    onModeChange?.(next);
  };

  const renamed = before.path !== after.path;
  const tabs = availableModes.length > 1;
  return (
    <DiffLayout
      layout={layout}
      bare={bare}
      reducedMotion={reduced}
      label={`Changes to ${after.path || before.path}`}
      contentLabel={
        mode === DIFF_REVIEW_MODE.rendered ? "Rendered changes" : "Raw Markdown changes"
      }
      heading={
        (renamed || tabs) && (
          <>
            {renamed && (
              <div>
                <DiffFileHeader path={after.path} from={before.path} />
              </div>
            )}
            {tabs && (
              <div>
                <ModeTabs
                  modes={availableModes}
                  mode={mode}
                  onChange={changeMode}
                  disabled={interactionDisabled}
                />
              </div>
            )}
          </>
        )
      }
      footer={
        !hideFooter && (
          <>
            {onCancel && (
              <Button size="sm" disabled={interactionDisabled} onClick={onCancel}>
                {cancelLabel}
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              aria-label={applyLabel}
              disabled={interactionDisabled || applyDisabled}
              onClick={onApply}
            >
              {applyLabel}
            </Button>
          </>
        )
      }
    >
      {mode === DIFF_REVIEW_MODE.rendered ? (
        <RenderedProseDiff before={before} after={after} layout={layout} reducedMotion={reduced} />
      ) : (
        <Suspense
          fallback={
            <div
              role="status"
              className="diff-layout__pending text-fixed-metadata leading-[calc(1/0.75)] text-muted"
            >
              Preparing raw diff…
            </div>
          }
        >
          <LazyRawDiffRenderer
            before={before}
            after={after}
            rawPatch={rawPatch}
            layout={layout}
            reducedMotion={reduced}
            bare={bare}
            fileHeader={fileHeader}
          />
        </Suspense>
      )}
    </DiffLayout>
  );
}

export type { DiffReviewProps } from "@/components/ui/diffReviewTypes";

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
  const change = side === "before" ? "removed" : "added";
  return (
    <div
      aria-label={side === "before" ? "Removed wording" : "Added wording"}
      className={clsx(
        "diff-layout__summary border-l-2 text-fixed-metadata leading-relaxed text-muted",
        change === "added" ? "border-ok/70" : "border-bad/60"
      )}
    >
      {pairs.map((pair, index) => (
        <div key={`${side}:${index}`} className="break-words">
          <WordDiffMarks
            line={side === "before" ? pair.before : pair.after}
            otherLine={side === "before" ? pair.after : pair.before}
            change={change}
            markClassName="font-mono text-fixed-metadata leading-[calc(1/0.75)]"
          />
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
  return (
    <DiffPane
      label={side === "before" ? "Before changes" : "After changes"}
      heading={side === "before" ? "Before" : "After"}
      summary={pairs.length > 0 && <ChangeSummary side={side} pairs={pairs} />}
    >
      <MarkdownDocument content={file.content} className="typeset-compact" />
    </DiffPane>
  );
}

function RenderedProseDiff({
  before,
  after,
  layout,
  reducedMotion = false
}: {
  before: DiffReviewFile;
  after: DiffReviewFile;
  layout: DiffReviewLayout;
  reducedMotion?: boolean;
}) {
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
