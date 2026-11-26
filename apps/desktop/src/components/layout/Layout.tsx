import "./sizes.css";
import "./layout.css";
import "./settings-rows.css";
import type { ComponentPropsWithRef, FormEventHandler, ReactElement, ReactNode, Ref } from "react";
import { use, useId, useState } from "react";
import clsx from "clsx";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { FactList } from "@/components/ui/FactList";
import { Button } from "@/components/ui/Button";
import { Disclosure } from "@/components/ui/Disclosure";
import type { LineEnd } from "@/components/ui/lineEnd";
import { CONTENT_LINE, ROW_LIST } from "@/components/ui/ListRow";
import { PanelRows } from "@/components/ui/PanelRows";
import { nestedOpener } from "@/components/ui/nestedOpener";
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

const TITLE_TAG = { page: "h1", bar: "h2", peek: "h2", dialog: "strong" } as const satisfies Record<
  SurfaceKind,
  string
>;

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
  row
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
      data={{ "data-kind": kind, "data-row": row ? "" : undefined }}
      lead={back}
      end={end === undefined ? undefined : { kind: "icon", node: end }}
    >
      {nav !== undefined ? (
        <div className="surface-head__nav">{nav}</div>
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
                <button type="button" className="surface-head__parent" onClick={parent.onOpen}>
                  {parent.label}
                </button>
                <ChevronRight className="surface-head__crumb" size={ICON.MD} aria-hidden="true" />
                <span className="surface-head__current">{title}</span>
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
  kind: "reading" | "editor";
  labelledBy: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <SurfaceKindContext value="page">
      <article
        className={kind === "editor" ? "surface-page reading-column" : "surface-page"}
        data-page={kind}
        aria-labelledby={labelledBy}
      >
        {children}
      </article>
    </SurfaceKindContext>
  );
}

type SurfaceBodyContent = Pick<
  ComponentPropsWithRef<typeof EdgeScroll>,
  "children" | "ref" | "onScroll" | "role" | "aria-label" | "aria-labelledby"
> & { kind?: "content" | "peek" | "plain" | "reading" | "review" };

export function SurfaceBody(
  props:
    | SurfaceBodyContent
    | { kind: "list"; label: string; rows: ReactNode; end?: ReactNode; notice?: ReactNode }
): React.JSX.Element {
  const surfaceKind = use(SurfaceKindContext);
  if (props.kind === "list") {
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
  const { kind = "content", ...content } = props;
  const body = {
    ...content,
    className: clsx(
      "layout-body",
      "scroll-thin",
      (kind === "peek" || kind === "reading" || surfaceKind === "page") && CONTENT_LINE
    ),
    "data-body": kind,
    "data-kind": surfaceKind,
    tabIndex: kind === "reading" ? -1 : undefined
  };
  return <EdgeScroll {...body} />;
}

export function SurfaceNav({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="surface-nav">{children}</div>;
}

/** `start`: what sits at the foot's start edge, apart from the actions (a destructive action, an error). */
export function SurfaceFoot({
  start,
  children
}: {
  start?: ReactNode;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <footer className="layout-foot">
      {present(start) && <div className="layout-foot__start">{start}</div>}
      {children}
    </footer>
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
  variant?: "rail" | "plain" | "compact-picker" | "document" | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const labelId = useId();
  const level = use(SurfaceKindContext) === "page" ? 2 : 3;
  const [ownOpen, setOwnOpen] = useState(fold === true || fold?.defaultOpen !== false);
  const shownMeta = present(meta) ? <span className="layout-section__meta">{meta}</span> : null;
  const lineEnd = sectionEnd(end, shownMeta, fold !== undefined);
  const body = (
    <div className="layout-section__body" data-section-layout={variant}>
      {children}
      {present(foot) && <p className="layout-section__foot">{foot}</p>}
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
          chevron={variant === "rail" ? "end" : undefined}
          metaPosition={variant === "document" ? "label" : undefined}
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

type CardKind = "text" | "rows" | "hang";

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
      className={clsx("layout-card", kind === "rows" && ROW_LIST)}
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
    | { kind?: "content" | "joined-form" | "summary" | "meter"; children: ReactNode; as?: "div" }
    | {
        kind?: "content";
        children: ReactNode;
        as: "form";
        onSubmit: FormEventHandler<HTMLFormElement>;
      }
): React.JSX.Element {
  const kind = props.kind ?? "content";
  const attributes = {
    className: "layout-card-block",
    "data-card-block": kind,
    "data-row-joined": kind === "joined-form" ? "" : undefined
  };
  if (props.as === "form") {
    return (
      <form {...attributes} onSubmit={props.onSubmit}>
        {props.children}
      </form>
    );
  }
  return <div {...attributes}>{props.children}</div>;
}

/**
 * Two form fields side by side in equal columns (City and Postal code), the form's field gap
 * between them; one column on a narrow surface. Its children are fields, nothing else.
 */
export function FieldPair({ children }: { children: [ReactNode, ReactNode] }): React.JSX.Element {
  return <div className="layout-field-pair">{children}</div>;
}

type StackContent = StackLayout &
  Pick<ComponentPropsWithRef<"div">, "children" | "hidden" | "role" | "aria-label"> & {
    "data-inspect-ui"?: boolean;
  };
type StackProps = StackContent &
  (
    | { as?: "div"; ref?: Ref<HTMLDivElement> | undefined }
    | { as: "ul"; ref?: Ref<HTMLUListElement> | undefined }
    | { as: "li"; ref?: Ref<HTMLLIElement> | undefined }
    | {
        /** A form whose fields stack: Enter in a field submits it, and a footer button can name it by `id`. */
        as: "form";
        id: string;
        onSubmit: FormEventHandler<HTMLFormElement>;
        ref?: Ref<HTMLFormElement> | undefined;
      }
  );

export function Stack(props: StackProps): React.JSX.Element {
  const { as, ref, gap, row, nowrap, align, children, hidden, role } = props;
  const attributes = {
    ...stackAttributes({ gap, row, nowrap, align }),
    hidden,
    role,
    "aria-label": props["aria-label"],
    "data-inspect-ui": props["data-inspect-ui"]
  };
  if (as === "ul")
    return (
      <ul {...attributes} ref={ref}>
        {children}
      </ul>
    );
  if (as === "li")
    return (
      <li {...attributes} ref={ref}>
        {children}
      </li>
    );
  if (as === "form")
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

export interface Link {
  readonly key: string;
  readonly icon: ReactElement;
  readonly label: string;
  readonly meta?: ReactNode;
  readonly disabled?: boolean;
  readonly title?: string | undefined;
  readonly onOpen: () => void;
  readonly nestedViewId?: string;
}

export function Links({ links }: { links: readonly Link[] }): React.JSX.Element | null {
  if (links.length === 0) return null;
  return (
    <ul className="layout-links" data-hangs="">
      {links.map((link) => (
        <li key={link.key}>
          <Button
            variant="quiet"
            size="sm"
            animateLabelWidth={false}
            {...(link.nestedViewId === undefined ? {} : nestedOpener(link.nestedViewId))}
            leadingIcon={link.icon}
            trailingIcon={<ChevronRight size={ICON.SM} aria-hidden />}
            title={link.title}
            disabled={link.disabled && link.title === undefined}
            disabledReason={link.disabled ? link.title : undefined}
            onClick={link.onOpen}
          >
            <span className="layout-links__label">{link.label}</span>
            {link.meta != null && <span className="layout-links__meta">{link.meta}</span>}
          </Button>
        </li>
      ))}
    </ul>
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
