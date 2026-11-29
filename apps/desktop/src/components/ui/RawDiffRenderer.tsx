import { MultiFileDiff, PatchDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { useMemo, useSyncExternalStore } from "react";
import clsx from "clsx";
import { DIFF_REVIEW_LAYOUT, type RawDiffRendererProps } from "@/components/ui/diffReviewTypes";
import { DiffFileHeader } from "@/components/ui/DiffFileHeader";
import { withCssVars } from "@/lib/dom/cssVars";
import { onThemeChange } from "@/lib/theme/themeChanges";
import { rootThemeIsDark } from "@/lib/theme/rootTheme";

function lineCount(content: string) {
  return content === "" ? 0 : content.split("\n").length;
}

function useDarkTheme() {
  return useSyncExternalStore(onThemeChange, rootThemeIsDark);
}

export function RawDiffRenderer({
  before,
  after,
  rawPatch,
  layout,
  reducedMotion = false,
  bare = false,
  fileHeader = false
}: RawDiffRendererProps): React.JSX.Element {
  const dark = useDarkTheme();
  const surface = bare ? "transparent" : "var(--color-bg-main)";
  const style = withCssVars({
    "--diff-review-bg": surface,
    "--diff-review-fg": "var(--color-ink)",
    "--diffs-bg": surface,
    "--diffs-fg": "var(--color-ink)",
    "--diffs-font-family": "var(--mono)",
    "--diffs-font-size": "var(--code-font-size)",
    "--diffs-line-height": "var(--leading-metadata)",
    background: surface,
    color: "var(--color-ink)",
    userSelect: "text",
    transition: reducedMotion ? "none" : undefined
  });
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () => ({
      diffStyle: layout === DIFF_REVIEW_LAYOUT.split ? "split" : "unified",
      overflow: "wrap",
      disableLineNumbers: false,
      expandUnchanged: false,
      disableFileHeader: true,
      disableBackground: bare,
      themeType: dark ? "dark" : "light"
    }),
    [bare, dark, layout]
  );

  return (
    <div
      data-raw-diff-renderer
      data-renderer="pierre"
      data-layout={layout}
      data-language="markdown"
      data-wrap="true"
      data-line-numbers="true"
      data-collapsed-hunks="true"
      data-motion={reducedMotion ? "reduced" : "standard"}
      data-theme={dark ? "dark" : "light"}
      data-before-lines={lineCount(before.content)}
      data-after-lines={lineCount(after.content)}
      data-before-bytes={before.content.length}
      data-after-bytes={after.content.length}
      aria-label={
        rawPatch !== undefined
          ? `Raw file changes for ${after.path || before.path}`
          : `Raw Markdown changes for ${after.path || before.path}`
      }
      className={clsx("min-w-0 overflow-visible text-ink", !bare && "bg-bg-main")}
      style={style}
    >
      {fileHeader && (
        <div className="py-1.5 px-[var(--diff-inset,0.75rem)]">
          <DiffFileHeader path={after.path || before.path} />
        </div>
      )}
      {rawPatch !== undefined ? (
        <PatchDiff patch={rawPatch} options={options} disableWorkerPool />
      ) : (
        <MultiFileDiff
          oldFile={{ name: before.path, contents: before.content }}
          newFile={{ name: after.path, contents: after.content }}
          options={options}
          disableWorkerPool
        />
      )}
    </div>
  );
}
