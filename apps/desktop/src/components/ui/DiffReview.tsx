import { Suspense, useState } from "react";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { Button } from "@/components/ui/Button";
import { createTabs } from "@/components/ui/Tabs";
import { DiffFileHeader } from "@/components/ui/DiffFileHeader";
import { RenderedProseDiff } from "@/components/ui/RenderedProseDiff";
import {
  type DiffReviewMode,
  type DiffReviewProps,
  DIFF_REVIEW_MODE
} from "@/components/ui/diffReviewTypes";
import { DiffLayout } from "@/components/layout/DiffLayout";
import { reduceMotion } from "@/lib/motion/reduceMotion";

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
            <div role="status" className="diff-layout__pending text-xs text-muted">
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
