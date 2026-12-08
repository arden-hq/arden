import "./layout.css";
import "./push.css";
import "./plate.css";
import "./inset.css";
import type { AppSettingsTargetId } from "@arden-hq/protocol/destinations";
import type { ComponentPropsWithRef, FormEventHandler, ReactNode, Ref } from "react";
import { use, useId, useState } from "react";
import clsx from "clsx";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { FactList } from "@/components/ui/FactList";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import type { LineEnd } from "@/components/ui/lineEnd";
import { CONTENT_LINE, ROW_LIST } from "@/components/ui/ListRow";
import { PanelRows } from "@/components/ui/PanelRows";
import { StatusMark } from "@/components/ui/StatusMark";
import { Tooltip } from "@/components/ui/Tooltip";
import { ChevronRight, X } from "@/components/icons";
import { useTruncated } from "@/hooks/useTruncated";
import { ICON } from "@/lib/theme/icons";
import type { StatusTone } from "@/lib/theme/statusTone";
import { Line } from "./Line";
import { SurfaceKindContext, useSurfaceKind, type SurfaceKind } from "./surfaceKindContext";
import { CORNER } from "./corners";
import { stackAttributes, type StackLayout } from "./stackAttributes";

const STACK_ELEMENT = { div: "div", form: "form", li: "li", ul: "ul" } as const;

const CARD_BLOCK_KIND = {
  content: "content",
  summary: "summary",
  meter: "meter",
  joinedForm: "joined-form"
} as const;
type CardBlockKind = (typeof CARD_BLOCK_KIND)[keyof typeof CARD_BLOCK_KIND];

const SURFACE_BODY_KIND = {
  content: "content",
  list: "list",
  reading: "reading",
  peek: "peek",
  plain: "plain",
  review: "review"
} as const;
type SurfaceBodyKind = (typeof SURFACE_BODY_KIND)[keyof typeof SURFACE_BODY_KIND];

const TITLE_TAG: Record<SurfaceKind, "h1" | "h2" | "strong"> = {
  page: "h1",
  bar: "h2",
  peek: "h2",
  dialog: "strong"
};

const HEAD_PAD_CLASS: Record<SurfaceKind, string> = {
  page: "pt-0 pb-4 min-h-0",
  bar: "py-0 min-h-[calc(var(--control-size-sm)+var(--stage-inset)*2)]",
  peek: "pt-[var(--surface-inset)] pb-0 min-h-0",
  dialog: "pt-[var(--surface-inset)] pb-0 min-h-0"
};

const HEAD_KIND_CLASS: Record<SurfaceKind, string> = {
  page: "[--head-pad-start:calc(var(--surface-inset)+var(--text-inset))] [--line-inset-end:var(--surface-inset)] gap-y-3.5 [.surface-page[data-page=reading]>&]:[--head-pad-start:var(--card-inset)] [.surface-page[data-page=reading]>&]:[--line-inset-end:0px] [.surface-page[data-page=reading]>&]:mx-[var(--page-inline)]",
  bar: String.raw`[--head-pad-start:var(--chrome-chat-title-start)] [--line-inset-end:var(--chrome-chat-title-end-inset)] [&>.surface-head\_\_lead]:gap-1.5`,
  peek: "[--head-pad-start:var(--surface-inset)] [--line-inset-end:var(--surface-inset)]",
  dialog: "[--head-pad-start:var(--surface-inset)] [--line-inset-end:var(--surface-inset)]"
};

const HEAD_TITLE_KIND_CLASS: Record<SurfaceKind, string> = {
  page: "min-h-[var(--control-size-md)] type-page-title tracking-[var(--tracking-title)] text-balance whitespace-normal",
  bar: "text-[length:var(--text-body)] font-medium tracking-[var(--tracking-heading)]",
  peek: "text-[length:var(--text-label)] font-medium",
  dialog: "text-[length:var(--text-base)] font-semibold"
};

const PAGE_KIND_CLASS: Record<SurfacePageKind, string> = {
  reading:
    "[--page-inline:calc((100%-min(100%,var(--reading-width)))/2+var(--content-gutter))] grid grid-rows-[auto_minmax(0,1fr)] h-full py-0",
  editor:
    "reading-column [--surface-inset:var(--space-1-5)] [--content-gutter:clamp(1rem,2.5vw,2rem)] max-[31rem]:[--content-gutter:var(--space-3)] grid grid-rows-[auto_minmax(0,1fr)] has-[>.layout-foot]:grid-rows-[auto_minmax(0,1fr)_3.375rem] h-full pt-[2.875rem] max-[46.25rem]:pt-14 pb-0"
};

const BODY_KIND_CLASS: Record<Exclude<SurfaceBodyKind, "list">, string> = {
  content:
    "grid flex-auto content-start gap-[var(--section-gap)] grid-cols-[minmax(0,1fr)] pt-[var(--section-gap)] px-[var(--surface-inset)] first:pt-[var(--surface-inset)]",
  peek: "block pt-3.5 px-[var(--surface-inset)] [&>:last-child]:mb-0",
  plain: "block pt-3.5 px-[var(--surface-inset)] [&>:last-child]:mb-0",
  reading:
    "block pt-3.5 px-[var(--surface-inset)] [&>:last-child]:mb-0 text-ink [overflow-wrap:anywhere] focus:outline-none",
  review:
    "[--diff-inset:var(--surface-inset)] grid flex-auto content-start gap-[var(--section-gap)] grid-cols-[minmax(0,1fr)] pt-1 px-[var(--surface-inset)]"
};

const SECTION_VARIANT_CLASS: Record<SectionVariant, string> = {
  rail: String.raw`[--section-label-height:2rem] [--row-hang-edge:0px] [--row-content-inset:var(--rail-label-inset)] [&_.disclosure\_\_head]:[--row-pad-inline:var(--rail-label-inset)] [&_.disclosure\_\_head]:[--line-inset-end:var(--rail-end-inset)] [&_.disclosure\_\_label]:text-muted [&_.disclosure\_\_label]:type-[var(--weight-semibold)_var(--workspace-rail-section-size)/var(--workspace-rail-section-leading)_var(--sans)] [&_.disclosure\_\_tail]:gap-1.5`,
  plain: "",
  "compact-picker": "[--section-label-height:0px] [--section-label-gap:var(--space-1-5)]",
  document: String.raw`[--row-content-inset:var(--space-2)] [--row-hang-edge:var(--space-2)] [--section-label-gap:var(--space-0-5)] [&>.disclosure>.disclosure\_\_heading]:justify-self-start [&>.disclosure>.disclosure\_\_heading]:min-w-0 [&_.disclosure\_\_label]:text-[length:var(--text-label)] [&_.disclosure\_\_label]:normal-case [&_.disclosure\_\_label]:tracking-normal`
};

const STACKED_HEAD_CLASS = String.raw`[&>.line\_\_main]:flex-col [&>.line\_\_main]:items-stretch [&>.line\_\_main]:gap-1`;
const RAIL_BODY_GAP_CLASS = String.raw`gap-[var(--list-gap)] [.layout-section\_\_top+&]:pt-[var(--list-gap)] [.disclosure\_\_body>&]:pt-[var(--list-gap)]`;
const DEFAULT_BODY_GAP_CLASS = String.raw`gap-[var(--section-label-gap)] [.layout-section\_\_top+&]:pt-[var(--section-label-gap)] [.disclosure\_\_body>&]:pt-[var(--section-label-gap)]`;
const PLAIN_BODY_INSET_CLASS = String.raw`px-[var(--card-inset)] [--row-content-inset:var(--space-2)] [--row-hang-edge:var(--space-2)] [.layout-section\_\_body[data-section-layout=plain]_&]:px-0`;
const PLAIN_BODY_ROW_INSET_CLASS = String.raw`[.layout-section\_\_body[data-section-layout=plain]_&]:[--row-content-inset:var(--space-2)]`;
const PLAIN_BODY_LINE_INSET_CLASS = String.raw`[.layout-section\_\_body[data-section-layout=plain]_&]:[--line-pad-start:0px] [.layout-section\_\_body[data-section-layout=plain]_&]:[--line-inset-end:0px]`;

export function SurfaceHead({
  back,
  parent,
  title,
  nav,
  titleId,
  titleText,
  wrap,
  onTitleClick,
  meta,
  status,
  statusTone,
  actions,
  onClose,
  closeRef,
  closeLabel = "Close",
  row,
  stacked = false
}: {
  back?: ReactNode;
  parent?: { readonly label: string; readonly onOpen: () => void } | undefined;
  title?: ReactNode;
  nav?: ReactNode;
  titleId?: string | undefined;
  titleText?: string | undefined;
  wrap?: "clamped" | "open" | undefined;
  onTitleClick?: (() => void) | undefined;
  meta?: ReactNode;
  status?: ReactNode;
  statusTone?: StatusTone | undefined;
  actions?: ReactNode;
  onClose?: (() => void) | undefined;
  closeRef?: Ref<HTMLButtonElement> | undefined;
  closeLabel?: string | undefined;
  row?: boolean | undefined;
  stacked?: boolean | undefined;
}): React.JSX.Element {
  const kind = useSurfaceKind();
  const Title = TITLE_TAG[kind];
  const own = titleText ?? (typeof title === "string" ? title : undefined);
  const whole = parent === undefined || own === undefined ? own : `${parent.label} › ${own}`;
  const [titleRef, cut] = useTruncated<HTMLHeadingElement>(whole ?? "");
  const end =
    actions != null || onClose !== undefined ? (
      <>
        {actions}
        {onClose !== undefined && (
          <Button
            iconOnly
            ref={closeRef}
            data-peek-close={kind === "peek" ? "" : undefined}
            aria-label={closeLabel}
            title={closeLabel}
            onClick={onClose}
          >
            <X size={ICON.SM} />
          </Button>
        )}
      </>
    ) : undefined;
  const headTitleInset = (kind === "peek" || kind === "dialog") && !stacked;
  return (
    <Line
      as="header"
      part="surface-head"
      skin={clsx(
        "[--line-end-min:0px] [--line-hangs:0] [container:surface-head/inline-size] flex-none",
        HEAD_KIND_CLASS[kind],
        row ? "py-0 min-h-[var(--modal-head-height)]" : HEAD_PAD_CLASS[kind],
        stacked && STACKED_HEAD_CLASS,
        wrap !== undefined && "items-start!"
      )}
      data={{
        "data-kind": kind,
        "data-row": row ? "" : undefined,
        "data-stacked": stacked ? "" : undefined
      }}
      lead={back}
      end={end === undefined ? undefined : { kind: "icon", node: end }}
    >
      {nav !== undefined ? (
        <div
          className={clsx(
            "surface-head__nav flex flex-1 items-center min-w-0 overflow-clip [overflow-clip-margin:var(--space-1)]",
            (back == null || back === false) &&
              (headTitleInset
                ? "[--tab-word-inset:max(0px,calc(var(--text-inset)-var(--row-inset)))] ps-[min(var(--row-inset),var(--text-inset))]"
                : "[--tab-word-inset:0px] ps-0")
          )}
        >
          {nav}
        </div>
      ) : (
        <Tooltip label={whole} disabled={!cut || whole === undefined}>
          <Title
            ref={titleRef}
            id={titleId}
            className={clsx(
              "surface-head__title min-w-0 my-0 text-ink",
              stacked
                ? "flex-none type-[var(--weight-medium)_var(--text-subsection)/1.25_var(--sans)] truncate"
                : clsx(
                    "flex-auto",
                    wrap === undefined && "truncate",
                    wrap === undefined && kind === "page" && "flex items-center",
                    HEAD_TITLE_KIND_CLASS[kind]
                  ),
              (back == null || back === false) && headTitleInset && "first:ps-[var(--text-inset)]",
              wrap !== undefined &&
                "mt-[calc((var(--control-size-sm)-1lh)/2)] whitespace-normal leading-normal [overflow-wrap:anywhere] [text-wrap:pretty]",
              wrap === "clamped" && "line-clamp-3",
              wrap === "open" && "block"
            )}
            data-wrap={wrap}
            onClick={onTitleClick}
          >
            {parent === undefined ? (
              title
            ) : (
              <>
                <button
                  type="button"
                  className="flex-none p-0 border-0 rounded-mark bg-transparent text-muted type-[inherit] [letter-spacing:inherit] cursor-pointer transition-colors duration-fast ease-out hover:text-ink"
                  onClick={parent.onOpen}
                >
                  {parent.label}
                </button>
                <ChevronRight
                  className="flex-none mx-1 text-muted"
                  size={ICON.MD}
                  aria-hidden="true"
                />
                <span className="min-w-0 truncate">{title}</span>
              </>
            )}
          </Title>
        </Tooltip>
      )}
      {meta != null && (
        <span
          className={clsx(
            "surface-head__meta min-w-0 text-muted type-meta tabular-nums",
            stacked ? "flex-none overflow-visible whitespace-normal" : "truncate",
            kind === "bar"
              ? "max-w-[30ch] flex-[0_1_auto] text-[length:var(--text-metadata)]"
              : "flex-none"
          )}
        >
          {meta}
        </span>
      )}
      {status != null && (
        <StatusMark kind="word" tone={statusTone ?? "neutral"} className="shrink-0" live>
          {status}
        </StatusMark>
      )}
    </Line>
  );
}

export function SurfacePage({
  kind,
  labelledBy,
  children
}: {
  kind: SurfacePageKind;
  labelledBy: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <SurfaceKindContext value="page">
      <article
        className={clsx("surface-page", PAGE_KIND_CLASS[kind])}
        data-page={kind}
        aria-labelledby={labelledBy}
      >
        {children}
      </article>
    </SurfaceKindContext>
  );
}

const SURFACE_PAGE_KIND = { reading: "reading", editor: "editor" } as const;
type SurfacePageKind = (typeof SURFACE_PAGE_KIND)[keyof typeof SURFACE_PAGE_KIND];

type SurfaceBodyContent = Pick<
  ComponentPropsWithRef<typeof EdgeScroll>,
  "children" | "ref" | "onScroll" | "role" | "aria-label" | "aria-labelledby"
> & { kind?: Exclude<SurfaceBodyKind, typeof SURFACE_BODY_KIND.list> };

export function SurfaceBody(
  props:
    | SurfaceBodyContent
    | {
        kind: typeof SURFACE_BODY_KIND.list;
        label: string;
        rows: ReactNode;
        end?: ReactNode;
        notice?: ReactNode;
      }
): React.JSX.Element {
  const surfaceKind = use(SurfaceKindContext);
  const sharedBody =
    "layout-body scroll-thin flex-auto min-w-0 min-h-0 overflow-y-auto overscroll-contain [&>*]:min-w-0 has-[>[data-bleed]]:px-0 has-[>[data-bleed]]:[&>:not([data-bleed])]:mx-[var(--surface-inset)] [.surface-page[data-page=reading]>&[data-kind=page]]:py-4 [.surface-page[data-page=reading]>&[data-kind=page]]:pb-6 [.surface-page[data-page=reading]>&[data-kind=page]]:px-[var(--page-inline)]";
  if (props.kind === SURFACE_BODY_KIND.list) {
    return (
      <EdgeScroll
        className={clsx(
          sharedBody,
          "[--list-row-height:var(--control-size-lg)] [--list-row-pad-block:var(--space-1)] [--row-inset:0px] [--row-edge:0px] [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)] grid content-start gap-[var(--section-gap)] grid-cols-[minmax(0,1fr)] pt-[var(--section-gap)] px-[var(--surface-inset)] pb-[var(--surface-inset)] first:pt-[var(--surface-inset)]",
          ROW_LIST
        )}
        data-body="list"
        data-kind={surfaceKind}
        role="region"
        aria-label={props.label}
      >
        {props.notice}
        <PanelRows full rows={props.rows} end={props.end} />
      </EdgeScroll>
    );
  }
  const { kind = SURFACE_BODY_KIND.content, ...content } = props;
  const body = {
    ...content,
    className: clsx(
      sharedBody,
      BODY_KIND_CLASS[kind],
      surfaceKind === "page" && kind !== SURFACE_BODY_KIND.peek
        ? "pb-[max(var(--surface-inset),var(--section-gap))]"
        : "pb-[var(--surface-inset)]",
      (kind === SURFACE_BODY_KIND.peek ||
        kind === SURFACE_BODY_KIND.reading ||
        surfaceKind === "page") &&
        CONTENT_LINE
    ),
    "data-body": kind,
    "data-kind": surfaceKind,
    tabIndex: kind === SURFACE_BODY_KIND.reading ? -1 : undefined
  };
  return <EdgeScroll {...body} />;
}

export function SurfaceNav({ children }: { children: ReactNode }): React.JSX.Element {
  return (
    <div className="flex-none pt-3 px-[var(--surface-inset)] pb-0 [&>.contents>.arden-tabs]:w-full [&>.contents>.arden-tabs>[role=tab]]:flex-1 [&>.contents>.arden-tabs>[role=tab]]:justify-center">
      {children}
    </div>
  );
}

const present = (node: ReactNode): boolean => node !== undefined && node !== null && node !== "";

function sectionEnd(
  end: Omit<LineEnd, "place"> | undefined,
  meta: ReactNode,
  folds: boolean
): Omit<LineEnd, "place"> | undefined {
  if (end === undefined) return meta === null || folds ? undefined : { kind: "value", node: meta };
  if (meta === null) return end;
  return {
    kind: "value",
    node: (
      <>
        {end.node}
        {meta}
      </>
    )
  };
}

type SectionFold =
  | true
  | {
      readonly defaultOpen?: boolean;
      readonly open?: boolean | undefined;
      readonly onOpenChange?: ((open: boolean) => void) | undefined;
    };

export function Section({
  label,
  meta,
  end,
  fold,
  foot,
  ref,
  variant,
  anchor,
  children
}: {
  label: string;
  meta?: ReactNode;
  end?: Omit<LineEnd, "place"> | undefined;
  fold?: SectionFold | undefined;
  foot?: ReactNode;
  ref?: Ref<HTMLElement> | undefined;
  variant?: SectionVariant | undefined;
  anchor?: AppSettingsTargetId | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const labelId = useId();
  const level = use(SurfaceKindContext) === "page" ? 2 : 3;
  const [ownOpen, setOwnOpen] = useState(fold === true || fold?.defaultOpen !== false);
  const shownMeta = present(meta) ? (
    <span className="whitespace-nowrap text-muted type-meta tabular-nums">{meta}</span>
  ) : null;
  const lineEnd = sectionEnd(end, shownMeta, fold !== undefined);
  const body = (
    <div
      className={clsx(
        "layout-section__body grid grid-cols-[minmax(0,1fr)] min-w-0",
        variant === SECTION_VARIANT.rail ? RAIL_BODY_GAP_CLASS : DEFAULT_BODY_GAP_CLASS,
        variant === SECTION_VARIANT.plain && PLAIN_BODY_INSET_CLASS
      )}
      data-section-layout={variant}
    >
      {children}
      {present(foot) && (
        <div className="text-muted type-meta [&_.arden-button[data-text-role=link]]:type-[inherit]">
          {foot}
        </div>
      )}
    </div>
  );
  const sectionClass = clsx(
    "layout-section [--row-hang-edge:0px] [--row-content-inset:var(--card-inset)] [.layout-card_&]:[--row-hang-edge:var(--card-row-inset)] [.layout-card_&]:[--row-content-inset:var(--card-row-inset)] grid min-w-0",
    variant && SECTION_VARIANT_CLASS[variant],
    variant === SECTION_VARIANT.plain && PLAIN_BODY_ROW_INSET_CLASS,
    ROW_LIST
  );
  if (fold !== undefined) {
    const held = fold === true ? {} : fold;
    return (
      <section
        ref={ref}
        className={sectionClass}
        data-variant={variant}
        data-setting-anchor={anchor}
        data-reveal-scope
        aria-label={label}
      >
        <Disclosure
          skin="section"
          chevron={variant === SECTION_VARIANT.rail ? "end" : undefined}
          metaPosition={variant === SECTION_VARIANT.document ? "label" : undefined}
          headingLevel={level}
          label={label}
          meta={end === undefined ? meta : undefined}
          end={lineEnd}
          open={held.open ?? ownOpen}
          onOpenChange={held.onOpenChange ?? setOwnOpen}
        >
          {body}
        </Disclosure>
      </section>
    );
  }
  const Label = level === 2 ? "h2" : "h3";
  return (
    <section
      ref={ref}
      className={sectionClass}
      data-variant={variant}
      data-setting-anchor={anchor}
      data-reveal-scope
      aria-labelledby={labelId}
    >
      <Line
        part="layout-section__top"
        skin={clsx(
          "[.layout-card_&]:[--line-pad-start:0px] [.layout-card_&]:[--line-inset-end:0px] [.layout-card_&]:[--hang-start:0px] [.layout-card_&]:[--hang-end:0px]",
          sectionTopInset(variant),
          variant === SECTION_VARIANT.plain && PLAIN_BODY_LINE_INSET_CLASS
        )}
        end={lineEnd}
      >
        <Label
          id={labelId}
          className={clsx(
            "layout-section__label min-w-0 my-0 truncate text-muted",
            variant === SECTION_VARIANT.rail &&
              "type-[var(--weight-semibold)_var(--workspace-rail-section-size)/var(--workspace-rail-section-leading)_var(--sans)]",
            variant === SECTION_VARIANT.compactPicker &&
              "text-[length:var(--text-label)] font-medium",
            variant !== SECTION_VARIANT.rail &&
              variant !== SECTION_VARIANT.compactPicker &&
              "type-group-label"
          )}
        >
          {label}
        </Label>
      </Line>
      {body}
    </section>
  );
}

const SECTION_VARIANT = {
  rail: "rail",
  plain: "plain",
  compactPicker: "compact-picker",
  document: "document"
} as const;
type SectionVariant = (typeof SECTION_VARIANT)[keyof typeof SECTION_VARIANT];

function sectionTopInset(variant: SectionVariant | undefined): string {
  if (variant === SECTION_VARIANT.rail)
    return "[--line-pad-start:var(--rail-label-inset)] [--line-inset-end:var(--rail-end-inset)] [--hang-start:var(--rail-label-inset)] [--hang-end:var(--rail-end-inset)] min-h-8";
  if (variant === SECTION_VARIANT.compactPicker)
    return "[--line-pad-start:0px] [--line-inset-end:0px] [--hang-start:0px] [--hang-end:0px] min-h-[var(--section-label-height)]";
  return "[--line-pad-start:var(--card-inset)] [--line-inset-end:var(--card-inset)] [--hang-start:var(--card-inset)] [--hang-end:var(--card-inset)] min-h-[var(--section-label-height)]";
}

const CARD_KIND = { text: "text", rows: "rows", hang: "hang" } as const;
type CardKind = (typeof CARD_KIND)[keyof typeof CARD_KIND];

export function Card({
  kind = "text",
  label,
  children
}: {
  kind?: CardKind;
  label?: string | undefined;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <CardFrame kind={kind} label={label}>
      {children}
    </CardFrame>
  );
}

export function SettingsRows({
  children,
  label
}: {
  children: ReactNode;
  label?: string | undefined;
}): React.JSX.Element {
  return (
    <CardFrame kind="rows" rowDensity="settings" label={label}>
      {children}
    </CardFrame>
  );
}

const SETTINGS_DENSITY = [
  "[--list-row-pad-block:var(--space-2-5)] [--list-row-height:calc(var(--control-size-md)+2*var(--list-row-pad-block))]",
  "[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_minmax(0,max-content)_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)] [&>*]:col-span-full",
  "[&:has(>[data-setting-columns=connection])]:[grid-template-columns:[start]_var(--card-row-inset)_[lead]_var(--row-lead-logo)_var(--row-gap-logo)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_minmax(0,max-content)_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=account])]:[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_150px_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=tool])]:[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_74px_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=skill])]:[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=archive])]:[grid-template-columns:[start]_var(--card-row-inset)_[lead]_var(--row-lead-logo-sm)_var(--row-gap-logo)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=file])]:[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_76px_var(--row-gap-logo)_[end]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=rule])]:[grid-template-columns:[start]_var(--card-row-inset)_[lead]_var(--row-lead-mark)_var(--row-gap-logo)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_minmax(0,max-content)_var(--row-gap-logo)_[end]_var(--control-size-sm)_[edge]_var(--card-row-inset)]",
  "[&:has(>[data-setting-columns=place])]:[grid-template-columns:[start]_var(--card-row-inset)_[body]_minmax(0,1fr)_var(--row-gap-logo)_[cell]_minmax(0,max-content)_[edge]_var(--card-row-inset)]",
  "[&_[data-settings-row]]:[--row-ink:var(--ink)] [&_[data-settings-row]:not([data-setting-columns=connection],[data-setting-columns=archive])]:[--row-lead-size:var(--row-lead-mark)] [&_[data-settings-row]]:text-[length:inherit] [&_[data-settings-row]]:leading-[inherit]",
  "[&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:grid [&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:[--row-pad-inline:var(--card-row-inset)] max-[32.5rem]:[&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:[--row-pad-inline:var(--space-3)]",
  "[&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:[grid-template-columns:[start]_calc(var(--row-pad-inline)-var(--row-lead-hang,0px))_[lead]_0px_0px_[body]_minmax(0,1fr)_var(--row-column-gap-lg)_[end]_minmax(0,max-content)_[edge]_var(--row-pad-inline)]",
  "[&:has(>[data-settings-row][data-lead])>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:[grid-template-columns:[start]_calc(var(--row-pad-inline)-var(--row-lead-hang,0px))_[lead]_calc(var(--row-lead-mark)+var(--row-lead-hang,0px))_var(--row-gap-wide)_[body]_minmax(0,1fr)_var(--row-column-gap-lg)_[end]_minmax(0,max-content)_[edge]_var(--row-pad-inline)]",
  "[&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:gap-x-0 [&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:px-0 [&>:is([data-settings-row=setting],[data-settings-row=dependent],.setting-row-hint)]:w-full",
  String.raw`[&_[data-settings-row]>.list-row\_\_lead]:[--row-lead-end:0px] [&_[data-settings-row]:not([data-settings-row=data])>.list-row\_\_lead]:[grid-column:lead] [&_[data-settings-row]>.list-row\_\_body]:[grid-column:body]`,
  String.raw`[&_[data-settings-row]>.list-row\_\_end]:[grid-column:end/-1] [&_[data-settings-row]>.list-row\_\_end]:w-auto [&_[data-settings-row]>.list-row\_\_end]:pe-[var(--line-pad-end)]`,
  String.raw`[&_[data-settings-row=data][data-end=chevron]]:[--line-end-min:0px] [&_[data-settings-row=data][data-end=chevron]>.list-row\_\_end]:text-muted [&_[data-settings-row=data][data-end=chevron]:hover>.list-row\_\_end]:text-ink`,
  "[&_[data-settings-row=setting]]:[--row-body-gap:var(--space-1)] [&_[data-settings-row=setting]]:[--row-detail-size:var(--text-label)]",
  String.raw`[&_[data-settings-row=setting]>.list-row\_\_body]:max-w-full [&_[data-settings-row=setting]_.list-row\_\_title]:text-ink [&_[data-settings-row=setting]_.list-row\_\_title]:text-[length:var(--text-body)]`,
  String.raw`[&_[data-settings-row=setting]_.list-row\_\_detail]:max-w-[26rem] [&_[data-settings-row=setting]_.list-row\_\_detail]:overflow-visible [&_[data-settings-row=setting]_.list-row\_\_detail]:whitespace-normal [&_[data-settings-row=setting]_.list-row\_\_detail]:[text-overflow:clip]`,
  String.raw`[&_[data-settings-row=setting]:has(.list-row\_\_detail)>.list-row\_\_lead]:self-start [&_[data-settings-row=setting]:has(.list-row\_\_detail)>.list-row\_\_lead]:mt-0.5`,
  "[&_[data-settings-row=setting][data-progress]]:items-start [&_[data-settings-row=setting][data-progress]]:tabular-nums [&_[data-settings-row=setting][data-progress]]:[text-wrap:pretty]",
  "[&>[data-settings-row=dependent]]:[--row-height:0px] [&>[data-settings-row=dependent]]:[--row-pad-block:0px] [&>[data-settings-row=dependent]]:[--row-ink:var(--ink-soft)] [&>[data-settings-row=dependent]]:text-[length:var(--text-label)] [&>[data-settings-row=dependent]]:pb-[calc(var(--space-3)+var(--row-end-end))] [&>[data-settings-row=dependent]:not(:has(+[data-settings-row=dependent]))]:pb-[calc(var(--space-1-5)+var(--row-end-end))] [&>[data-settings-row=dependent][data-lead]]:[--row-height:calc(var(--control-size-sm)+var(--space-1-5))] [&>[data-settings-row=dependent][data-lead]]:pb-[var(--row-end-end)]",
  "[&>:is([data-settings-row=data],.setting-data-head)]:grid [&>:is([data-settings-row=data],.setting-data-head)]:grid-cols-subgrid [&>:is([data-settings-row=data],.setting-data-head)]:gap-x-0 [&>:is([data-settings-row=data],.setting-data-head)]:px-0 [&>:is([data-settings-row=data],.setting-data-head)]:w-full",
  "[&_[data-settings-row=data]]:[--row-body-gap:var(--space-1)] [&_[data-settings-row=data]]:[--row-detail-size:var(--text-label)] [&_[data-settings-row=data]]:[--row-pad-inline:var(--card-row-inset)]",
  "[&_[data-setting-columns=connection]]:[--row-lead-size:var(--row-lead-logo)] [&_[data-setting-columns=archive]]:[--row-lead-size:var(--row-lead-logo-sm)]",
  String.raw`[&_[data-settings-row=data]>.list-row\_\_cell]:[grid-column:cell] [&_[data-settings-row=data]>.list-row\_\_cell]:w-auto [&_[data-settings-row=data]>.list-row\_\_cell]:flex [&_[data-settings-row=data]>.list-row\_\_cell]:justify-end [&_[data-settings-row=data]>.list-row\_\_cell]:text-right`,
  String.raw`[&_[data-settings-row=data][data-muted]>.list-row\_\_body]:opacity-[var(--opacity-disabled)]`,
  String.raw`[&_[data-settings-row=data][data-setting-columns=file]>.list-row\_\_cell]:text-ink-soft [&_[data-settings-row=data][data-setting-columns=file]>.list-row\_\_cell]:text-[length:var(--text-label)] [&_[data-settings-row=data][data-setting-columns=file]>.list-row\_\_cell]:tabular-nums`,
  String.raw`[&_[data-settings-row=data]:is([data-setting-columns=model],[data-setting-columns=place])>.list-row\_\_cell]:tabular-nums`,
  String.raw`[&_[data-settings-row=data][data-setting-columns=model]:not([data-end])>.list-row\_\_cell]:[grid-column:cell/-2]`,
  String.raw`[&_[data-settings-row=data]>.list-row\_\_lead]:[grid-column:1/body] [&_[data-settings-row=data]>.list-row\_\_lead]:w-auto [&_[data-settings-row=data]>.list-row\_\_lead]:justify-items-start [&_[data-settings-row=data]>.list-row\_\_lead]:ps-[calc(var(--card-row-inset)-var(--row-lead-hang))]`,
  String.raw`[&_[data-settings-row=data]_.list-row\_\_detail_b]:text-ink-soft [&_[data-settings-row=data]_.list-row\_\_detail_b]:font-medium`
].join(" ");

function CardFrame({
  kind,
  label,
  rowDensity,
  children
}: {
  kind: CardKind;
  label: string | undefined;
  rowDensity?: "settings";
  children: ReactNode;
}) {
  return (
    <div
      className={clsx(
        "layout-card [--r-cap:var(--r-card)] [--surface-radius:var(--r-self)] min-w-0 p-[var(--surface-inset)] empty:hidden",
        kind === CARD_KIND.rows &&
          clsx(
            "[--surface-inset:calc(var(--card-inset)-var(--card-row-inset))] [--row-inset:0px] [--row-edge:0px] [--row-hang-edge:0px] [--row-content-inset:var(--card-row-inset)] [--row-pad-block:var(--space-1)] bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)] [&_.layout-card-block]:px-[var(--card-row-inset)]",
            rowDensity === "settings" ? ["grid", SETTINGS_DENSITY] : "flex flex-col",
            ROW_LIST
          ),
        kind === CARD_KIND.text &&
          "[--surface-inset:var(--card-inset)] bg-[var(--group-fill)] shadow-[inset_0_0_0_var(--border-width)_var(--line)]",
        kind === CARD_KIND.hang &&
          "[--surface-inset:var(--card-inset)] flex flex-col gap-2 bg-transparent transition-colors duration-fast ease-out hover:has-[:read-write]:bg-[var(--state-hover-bg)] focus-within:bg-[var(--state-hover-bg)] [.surface-peek:not([data-pointer=moved])_&:not(:focus-within)]:bg-transparent [&>.arden-note-field]:block [&>.arden-note-field]:min-h-0 [&>.arden-note-field]:text-ink-soft [&>.arden-note-field]:[field-sizing:content]"
      )}
      {...CORNER.fill}
      data-kind={kind}
      data-row-density={rowDensity}
      role={label === undefined ? undefined : "group"}
      aria-label={label}
    >
      {children}
    </div>
  );
}

export function CardBlock(
  props:
    | { kind?: CardBlockKind; children: ReactNode; as?: typeof STACK_ELEMENT.div }
    | {
        kind?: typeof CARD_BLOCK_KIND.content;
        children: ReactNode;
        as: typeof STACK_ELEMENT.form;
        onSubmit: FormEventHandler<HTMLFormElement>;
      }
): React.JSX.Element {
  const kind = props.kind ?? CARD_BLOCK_KIND.content;
  let kindClass = "grid grid-cols-[minmax(0,1fr)] gap-3 py-3";
  if (kind === CARD_BLOCK_KIND.joinedForm)
    kindClass = "grid grid-cols-[minmax(0,1fr)] gap-3 pt-0 pb-4";
  else if (kind === CARD_BLOCK_KIND.meter)
    kindClass = "grid grid-cols-[minmax(0,1fr)] gap-3 pt-3.5 pb-1.5";
  else if (kind === CARD_BLOCK_KIND.summary) kindClass = "flex items-baseline gap-2.5 pt-3.5 pb-0";
  const attributes = {
    className: clsx(
      "layout-card-block min-w-0 text-muted text-label leading-[var(--leading-body)]",
      kindClass
    ),
    "data-card-block": kind,
    "data-row-joined": kind === CARD_BLOCK_KIND.joinedForm ? "" : undefined
  };
  if (props.as === STACK_ELEMENT.form) {
    return (
      <form {...attributes} onSubmit={props.onSubmit}>
        {props.children}
      </form>
    );
  }
  return <div {...attributes}>{props.children}</div>;
}

export function FieldPair({
  children,
  split = "even"
}: {
  children: [ReactNode, ReactNode];
  split?: "even" | "wide-end";
}): React.JSX.Element {
  return (
    <div
      className={clsx(
        "grid gap-3 max-[32.5rem]:grid-cols-[minmax(0,1fr)]",
        split === "wide-end"
          ? "grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
          : "grid-cols-[repeat(2,minmax(0,1fr))]"
      )}
      data-split={split}
    >
      {children}
    </div>
  );
}

type StackContent = StackLayout &
  Pick<ComponentPropsWithRef<"div">, "children" | "hidden" | "role" | "aria-label"> & {
    "data-inspect-ui"?: boolean;
    anchor?: AppSettingsTargetId | undefined;
  };
type StackProps = StackContent &
  (
    | { as?: typeof STACK_ELEMENT.div; ref?: Ref<HTMLDivElement> | undefined }
    | { as: typeof STACK_ELEMENT.ul; ref?: Ref<HTMLUListElement> | undefined }
    | { as: typeof STACK_ELEMENT.li; ref?: Ref<HTMLLIElement> | undefined }
    | {
        as: typeof STACK_ELEMENT.form;
        id: string;
        onSubmit: FormEventHandler<HTMLFormElement>;
        ref?: Ref<HTMLFormElement> | undefined;
      }
  );

export function Stack(props: StackProps): React.JSX.Element {
  const { as, ref, children, hidden, role } = props;
  const attributes = {
    ...stackAttributes(props),
    hidden,
    role,
    "aria-label": props["aria-label"],
    "data-inspect-ui": props["data-inspect-ui"],
    "data-setting-anchor": props.anchor
  };
  if (as === STACK_ELEMENT.ul)
    return (
      <ul {...attributes} ref={ref}>
        {children}
      </ul>
    );
  if (as === STACK_ELEMENT.li)
    return (
      <li {...attributes} ref={ref}>
        {children}
      </li>
    );
  if (as === STACK_ELEMENT.form)
    return (
      <form {...attributes} ref={ref} id={props.id} onSubmit={props.onSubmit}>
        {children}
      </form>
    );
  return (
    <div {...attributes} ref={ref}>
      {children}
    </div>
  );
}

export function SectionGroup({
  children,
  hidden
}: {
  children: ReactNode;
  hidden?: boolean;
}): React.JSX.Element {
  return (
    <Stack gap="section" hidden={hidden}>
      {children}
    </Stack>
  );
}

export function FactSummary({
  kind,
  children
}: {
  kind: "headline" | "summary";
  children: ReactNode;
}): React.JSX.Element {
  return <FactList layout={kind}>{children}</FactList>;
}
