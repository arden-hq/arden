import { useMemo, useState, useSyncExternalStore } from "react";
import clsx from "clsx";
import {
  buildDiffLineGroups,
  patchLines,
  type DiffLineGroup,
  type RawDiffRendererProps,
  DIFF_LINE_GROUP_KIND,
  PATCH_LINE_KIND,
  DIFF_REVIEW_LAYOUT
} from "@/components/ui/diffReviewTypes";
import { DiffFileHeader } from "@/components/ui/DiffFileHeader";
import "@/components/layout/diff-layout.css";
import { withCssVars } from "@/lib/dom/cssVars";
import { onThemeChange } from "@/lib/theme/themeChanges";
import { rootThemeIsDark } from "@/lib/theme/rootTheme";
import { KEY } from "@/lib/dom/keys";
import { WORD_DIFF_CHANGE } from "@/components/ui/DiffMarkValues";
import { RELATIVE_SIDE, type RelativeSide } from "@/lib/relativeSide";

type Change = (typeof WORD_DIFF_CHANGE)[keyof typeof WORD_DIFF_CHANGE];

const COLLAPSE_THRESHOLD = 7;
const LEADING_CONTEXT = 1;
const TRAILING_CONTEXT = 2;

function lineCount(content: string) {
  return content === "" ? 0 : content.split("\n").length;
}

function useDarkTheme() {
  return useSyncExternalStore(onThemeChange, rootThemeIsDark);
}

function RawCell({
  side,
  line,
  number,
  change
}: {
  side: RelativeSide;
  line: string | undefined;
  number: number | undefined;
  change: Change | undefined;
}) {
  const placeholder = line === undefined;
  return (
    <div
      role="cell"
      data-side={side}
      data-change-line={change}
      data-placeholder={placeholder ? side : undefined}
      aria-label={placeholder ? `No ${side} line` : undefined}
      className={clsx(
        "font-mono text-[length:var(--code-font-size)] leading-[var(--leading-metadata)]",
        change === WORD_DIFF_CHANGE.removed && "bg-bad-soft",
        change === WORD_DIFF_CHANGE.added && "bg-ok-soft",
        placeholder && "bg-surface-soft/35"
      )}
    >
      <span
        aria-hidden
        data-line-number={number}
        className="select-none border-r border-line text-right tabular-nums text-muted"
      >
        {number ?? ""}
      </span>
      {placeholder ? (
        <span aria-hidden className="block min-w-0 border-l-2 border-transparent" />
      ) : (
        <code
          data-raw-line
          className={clsx(
            "block min-w-0 break-words text-ink",
            change === WORD_DIFF_CHANGE.removed && "border-l-2 border-bad/70",
            change === WORD_DIFF_CHANGE.added && "border-l-2 border-ok/70"
          )}
          style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
        >
          {line}
        </code>
      )}
    </div>
  );
}

function lineNumber(group: DiffLineGroup, side: RelativeSide, index: number) {
  return (side === RELATIVE_SIDE.before ? group.beforeStart : group.afterStart) + index + 1;
}

function pairedLine(group: DiffLineGroup, index: number) {
  const common = group.kind === DIFF_LINE_GROUP_KIND.common;
  return (
    <div
      key={`${group.id}:pair:${index}`}
      role="row"
      data-paired-row
      data-context-row={common ? "true" : undefined}
      data-change-row={common ? undefined : "true"}
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-stretch divide-x divide-line"
    >
      <RawCell
        side="before"
        line={group.beforeLines[index]}
        number={
          group.beforeLines[index] === undefined ? undefined : lineNumber(group, "before", index)
        }
        change={common || group.beforeLines[index] === undefined ? undefined : "removed"}
      />
      <RawCell
        side="after"
        line={group.afterLines[index]}
        number={
          group.afterLines[index] === undefined ? undefined : lineNumber(group, "after", index)
        }
        change={common || group.afterLines[index] === undefined ? undefined : "added"}
      />
    </div>
  );
}

function PairedLines({
  group,
  from = 0,
  to
}: {
  group: DiffLineGroup;
  from?: number;
  to?: number;
}) {
  const count = Math.max(group.beforeLines.length, group.afterLines.length);
  const end = to ?? count;
  return (
    <>
      {Array.from({ length: Math.max(0, end - from) }, (_, offset) =>
        pairedLine(group, from + offset)
      )}
    </>
  );
}

function ExpandRow({
  hidden,
  expanded,
  onToggle,
  columnSpan = 1
}: {
  hidden: number;
  expanded: boolean;
  onToggle: () => void;
  columnSpan?: number;
}) {
  return (
    <div role="row" className="grid grid-cols-1">
      <div role="cell" aria-colspan={columnSpan}>
        <button
          type="button"
          aria-label={`${expanded ? "Hide" : "Show"} ${hidden} unchanged lines`}
          aria-expanded={expanded}
          onClick={onToggle}
          onKeyDown={(event) => {
            if (event.key !== KEY.enter && event.key !== KEY.space) return;
            event.preventDefault();
            onToggle();
          }}
          className="sticky left-0 my-1 w-full rounded-house border border-line bg-surface-soft px-2 py-1 font-sans text-2xs text-muted hover:text-ink"
        >
          {expanded ? "Hide" : "Show"} {hidden} unchanged lines
        </button>
      </div>
    </div>
  );
}

function PairedGroup({
  group,
  expanded,
  onToggle
}: {
  group: DiffLineGroup;
  expanded: boolean;
  onToggle: () => void;
}) {
  const count = group.beforeLines.length;
  if (group.kind === DIFF_LINE_GROUP_KIND.changed || count < COLLAPSE_THRESHOLD)
    return <PairedLines group={group} />;
  const hidden = count - LEADING_CONTEXT - TRAILING_CONTEXT;
  return (
    <>
      <PairedLines group={group} to={LEADING_CONTEXT} />
      <ExpandRow hidden={hidden} expanded={expanded} onToggle={onToggle} columnSpan={2} />
      {expanded && (
        <PairedLines group={group} from={LEADING_CONTEXT} to={count - TRAILING_CONTEXT} />
      )}
      <PairedLines group={group} from={count - TRAILING_CONTEXT} />
    </>
  );
}

function SplitComparison({
  groups,
  expanded,
  onToggle
}: {
  groups: DiffLineGroup[];
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  return (
    <section role="table" aria-label="Split raw Markdown comparison" className="min-w-0 bg-bg-main">
      <div
        role="row"
        className="scroll-head z-[var(--z-sticky)] grid grid-cols-2 divide-x divide-line border-b border-line bg-surface"
      >
        <div
          role="columnheader"
          aria-label="Before raw Markdown"
          className="diff-layout__raw-heading text-2xs font-semibold text-muted"
        >
          Before
        </div>
        <div
          role="columnheader"
          aria-label="After raw Markdown"
          className="diff-layout__raw-heading text-2xs font-semibold text-muted"
        >
          After
        </div>
      </div>
      <div role="rowgroup" data-raw-diff-lines>
        {groups.map((group) => (
          <PairedGroup
            key={group.id}
            group={group}
            expanded={expanded.has(group.id)}
            onToggle={() => onToggle(group.id)}
          />
        ))}
      </div>
    </section>
  );
}

function StackedLine({
  group,
  side,
  index
}: {
  group: DiffLineGroup;
  side: RelativeSide;
  index: number;
}) {
  const line = side === RELATIVE_SIDE.before ? group.beforeLines[index] : group.afterLines[index];
  const change = group.kind === DIFF_LINE_GROUP_KIND.changed ? SIDE_CHANGE[side] : undefined;
  return (
    <div role="row" key={`${group.id}:${side}:${index}`}>
      <RawCell side={side} line={line} number={lineNumber(group, side, index)} change={change} />
    </div>
  );
}

function StackedLines({
  group,
  side,
  from = 0,
  to
}: {
  group: DiffLineGroup;
  side: RelativeSide;
  from?: number;
  to?: number;
}) {
  const lines = side === RELATIVE_SIDE.before ? group.beforeLines : group.afterLines;
  return (
    <>
      {lines.slice(from, to).map((_, offset) => (
        <StackedLine
          key={`${group.id}:${side}:${from + offset}`}
          group={group}
          side={side}
          index={from + offset}
        />
      ))}
    </>
  );
}

function StackedGroup({
  group,
  side,
  expanded,
  onToggle
}: {
  group: DiffLineGroup;
  side: RelativeSide;
  expanded: boolean;
  onToggle: () => void;
}) {
  const sideLines = side === RELATIVE_SIDE.before ? group.beforeLines : group.afterLines;
  if (group.kind === DIFF_LINE_GROUP_KIND.changed || sideLines.length < COLLAPSE_THRESHOLD)
    return <StackedLines group={group} side={side} />;
  const hidden = sideLines.length - LEADING_CONTEXT - TRAILING_CONTEXT;
  return (
    <>
      <StackedLines group={group} side={side} to={LEADING_CONTEXT} />
      <ExpandRow hidden={hidden} expanded={expanded} onToggle={onToggle} />
      {expanded && (
        <StackedLines
          group={group}
          side={side}
          from={LEADING_CONTEXT}
          to={sideLines.length - TRAILING_CONTEXT}
        />
      )}
      <StackedLines group={group} side={side} from={sideLines.length - TRAILING_CONTEXT} />
    </>
  );
}

function StackedPane({
  side,
  groups,
  expanded,
  onToggle
}: {
  side: RelativeSide;
  groups: DiffLineGroup[];
  expanded: ReadonlySet<string>;
  onToggle: (id: string) => void;
}) {
  const label = side === RELATIVE_SIDE.before ? "Before raw Markdown" : "After raw Markdown";
  return (
    <section role="table" aria-label={label} className="min-w-0 bg-bg-main">
      <h2 className="scroll-head z-[var(--z-sticky)] border-b border-line bg-surface diff-layout__raw-heading text-2xs font-semibold text-muted">
        {side === RELATIVE_SIDE.before ? "Before" : "After"}
      </h2>
      <div role="rowgroup" data-raw-diff-lines>
        {groups.map((group) => (
          <StackedGroup
            key={`${side}:${group.id}`}
            group={group}
            side={side}
            expanded={expanded.has(group.id)}
            onToggle={() => onToggle(group.id)}
          />
        ))}
      </div>
    </section>
  );
}

function UnifiedPatch({ patch }: { patch: string }) {
  return (
    <section
      role="table"
      aria-label="Unified raw file diff"
      className="py-1 font-mono text-[length:var(--code-font-size)] leading-[var(--leading-metadata)]"
    >
      <div role="rowgroup" data-raw-diff-lines>
        {patchLines(patch).map((line, index) => (
          <div
            role="row"
            key={index}
            data-patch-line={line.kind}
            className={clsx(
              line.kind === PATCH_LINE_KIND.hunk && "text-muted",
              line.kind === PATCH_LINE_KIND.added && "bg-ok-soft",
              line.kind === PATCH_LINE_KIND.removed && "bg-bad-soft"
            )}
          >
            <code
              role="cell"
              className={clsx(
                "whitespace-pre-wrap [overflow-wrap:anywhere]",
                line.kind !== PATCH_LINE_KIND.hunk && "text-ink"
              )}
            >
              {line.text || " "}
            </code>
          </div>
        ))}
      </div>
    </section>
  );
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
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const groups = useMemo(
    () => (rawPatch === undefined ? buildDiffLineGroups(before.content, after.content) : []),
    [before.content, after.content, rawPatch]
  );
  const toggle = (id: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const surface = bare ? "transparent" : "var(--color-bg-main)";
  const style = withCssVars({
    "--diff-review-bg": surface,
    "--diff-review-fg": "var(--color-ink)",
    background: surface,
    color: "var(--color-ink)",
    userSelect: "text",
    transition: reducedMotion ? "none" : undefined
  });
  return (
    <div
      data-raw-diff-renderer
      data-renderer="local"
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
      className={clsx("text-ink", !bare && "bg-bg-main")}
      style={style}
    >
      {fileHeader && (
        <div className="diff-layout__raw-file">
          <DiffFileHeader path={after.path || before.path} />
        </div>
      )}
      {rawPatch !== undefined && <UnifiedPatch patch={rawPatch} />}
      {rawPatch === undefined &&
        (layout === DIFF_REVIEW_LAYOUT.split ? (
          <SplitComparison groups={groups} expanded={expanded} onToggle={toggle} />
        ) : (
          <div className="grid grid-cols-1 divide-y divide-line">
            <StackedPane side="before" groups={groups} expanded={expanded} onToggle={toggle} />
            <StackedPane side="after" groups={groups} expanded={expanded} onToggle={toggle} />
          </div>
        ))}
    </div>
  );
}

const SIDE_CHANGE: Record<RelativeSide, Change> = {
  before: WORD_DIFF_CHANGE.removed,
  after: WORD_DIFF_CHANGE.added
};
