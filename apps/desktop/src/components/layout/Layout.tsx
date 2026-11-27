import "./sizes.css";
import "./layout.css";
import "./push.css";
import "./settings-rows.css";
import "./plate.css";
import "./inset.css";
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
  return (
    <Line
      as="header"
      part="surface-head"
      data={{
        "data-kind": kind,
        "data-row": row ? "" : undefined,
        "data-stacked": stacked ? "" : undefined
      }}
      lead={back}
      end={end === undefined ? undefined : { kind: "icon", node: end }}
    >
      {nav !== undefined ? (
        <div className="surface-head__nav flex flex-1 items-center min-w-0 overflow-clip [overflow-clip-margin:var(--space-1)]">
          {nav}
        </div>
      ) : (
        <Tooltip label={whole} disabled={!cut || whole === undefined}>
          <Title
            ref={titleRef}
            id={titleId}
            className="surface-head__title"
            data-wrap={wrap}
            onClick={onTitleClick}
          >
            {parent === undefined ? (
              title
            ) : (
              <>
                <button
                  type="button"
                  className="flex-none p-0 border-0 rounded-mark bg-transparent text-muted [font:inherit] [letter-spacing:inherit] cursor-pointer transition-colors duration-fast ease-out hover:text-ink"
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
      {meta != null && <span className="surface-head__meta">{meta}</span>}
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
        className={
          kind === SURFACE_PAGE_KIND.editor ? "surface-page reading-column" : "surface-page"
        }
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
  if (props.kind === SURFACE_BODY_KIND.list) {
    return (
      <EdgeScroll
        className={clsx("layout-body scroll-thin", ROW_LIST)}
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
      "layout-body",
      "scroll-thin",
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
    <div className="flex-none pt-3 px-[var(--surface-inset)] pb-0 [&>.arden-tabs]:w-full [&>.arden-tabs>[role=tab]]:flex-1 [&>.arden-tabs>[role=tab]]:justify-center">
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
  children
}: {
  label: string;
  meta?: ReactNode;
  end?: Omit<LineEnd, "place"> | undefined;
  fold?: SectionFold | undefined;
  foot?: ReactNode;
  ref?: Ref<HTMLElement> | undefined;
  variant?: SectionVariant | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const labelId = useId();
  const level = use(SurfaceKindContext) === "page" ? 2 : 3;
  const [ownOpen, setOwnOpen] = useState(fold === true || fold?.defaultOpen !== false);
  const shownMeta = present(meta) ? (
    <span className="whitespace-nowrap text-muted [font:var(--type-meta)] tabular-nums">
      {meta}
    </span>
  ) : null;
  const lineEnd = sectionEnd(end, shownMeta, fold !== undefined);
  const body = (
    <div className="layout-section__body" data-section-layout={variant}>
      {children}
      {present(foot) && (
        <div className="text-muted [font:var(--type-meta)] [&_.arden-button[data-text-role=link]]:[font:inherit]">
          {foot}
        </div>
      )}
    </div>
  );
  if (fold !== undefined) {
    const held = fold === true ? {} : fold;
    return (
      <section
        ref={ref}
        className={clsx("layout-section", ROW_LIST)}
        data-variant={variant}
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
      className={clsx("layout-section", ROW_LIST)}
      data-variant={variant}
      data-reveal-scope
      aria-labelledby={labelId}
    >
      <Line part="layout-section__top" end={lineEnd}>
        <Label id={labelId} className="layout-section__label">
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
      className={clsx("layout-card", kind === CARD_KIND.rows && ROW_LIST)}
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
      "layout-card-block min-w-0 text-muted text-sm leading-[var(--leading-body)]",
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
    "data-inspect-ui": props["data-inspect-ui"]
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
