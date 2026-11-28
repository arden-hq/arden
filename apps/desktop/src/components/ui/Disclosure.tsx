import { useId, useState, type ReactNode, type Ref } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import clsx from "clsx";
import { ChevronRight } from "@/components/icons";
import { Collapse } from "@/components/ui/Collapse";
import type { LineEnd } from "@/components/ui/lineEnd";
import { ListRow } from "@/components/ui/ListRow";
import { ICON } from "@/lib/theme/icons";
import { type AxisAlign } from "@/lib/dom/placement";

const CENTERED_HEAD_CLASS = String.raw`justify-center [&_.list-row\_\_body]:flex-none`;

export function Disclosure({
  label,
  meta,
  metaPosition = "end",
  density = "compact",
  wrap = false,
  end,
  tabIndex,
  align = "start",
  skin,
  chevron = "label",
  disabled = false,
  headingLevel,
  open: openProp,
  onOpenChange,
  defaultOpen = false,
  lazy = false,
  className,
  bodyClassName,
  note = false,
  ref,
  children
}: {
  label: ReactNode;
  meta?: ReactNode;
  metaPosition?: DisclosureMetaPosition | undefined;
  density?: "compact" | "regular" | "tall";
  wrap?: boolean;
  end?: Omit<LineEnd, "place"> | undefined;
  tabIndex?: number | undefined;
  align?: AxisAlign;
  skin?: DisclosureSkin | undefined;
  chevron?: DisclosureChevron | undefined;
  disabled?: boolean;
  headingLevel?: 2 | 3;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  defaultOpen?: boolean;
  lazy?: boolean;
  className?: string;
  bodyClassName?: string;
  note?: boolean;
  ref?: Ref<HTMLDivElement> | undefined;
  children: ReactNode;
}): React.JSX.Element {
  const [ownOpen, setOwnOpen] = useState(defaultOpen);
  const bodyId = useId();
  const open = openProp ?? ownOpen;
  const setOpen = onOpenChange ?? setOwnOpen;
  const arrow = disabled ? undefined : (
    <ChevronRight
      aria-hidden
      size={ICON.SM}
      className={clsx(
        "text-muted transition-transform duration-panel ease-out",
        open && "rotate-90",
        skin !== undefined && "size-3.5"
      )}
    />
  );
  const tail = (
    <span className="disclosure__tail inline-flex items-center">
      {meta}
      {arrow}
    </span>
  );
  const tailEnd: LineEnd | undefined =
    chevron === "end" && end === undefined ? { kind: "chevron", node: tail } : undefined;
  const rowMeta = chevron === "end" ? tail : meta;
  let endMeta: ReactNode;
  if (tailEnd === undefined && metaPosition === "end") {
    endMeta =
      skin !== undefined ? (
        <span className="block type-meta text-muted tabular-nums">{rowMeta}</span>
      ) : (
        rowMeta
      );
  }
  const head = (
    <Collapsible.Trigger
      disabled={disabled}
      render={
        <ListRow
          as="button"
          density={density}
          sizing={metaPosition === "label" ? "content" : undefined}
          wrap={wrap}
          end={end === undefined ? tailEnd : { ...end, place: "beside" }}
          tabIndex={tabIndex}
          hang={skin !== "trail"}
          className={clsx(
            "disclosure__head",
            align === "center" && CENTERED_HEAD_CLASS,
            skin === "trail" && "disabled:cursor-default",
            skin === "section" && "self-center"
          )}
          aria-controls={disabled ? undefined : bodyId}
          tag={
            chevron === "label" ? (
              <>
                {metaPosition === "label" && <span className="list-row__meta">{meta}</span>}
                {arrow}
              </>
            ) : undefined
          }
          label={
            <span className="disclosure__label">
              {skin === "section" ? (
                <span className="type-group-label text-muted">{label}</span>
              ) : (
                label
              )}
            </span>
          }
          meta={endMeta}
        />
      }
    />
  );
  const Heading = headingLevel === undefined ? undefined : (`h${headingLevel}` as const);
  return (
    <Collapsible.Root
      ref={ref}
      open={open}
      disabled={disabled}
      onOpenChange={setOpen}
      className={clsx(
        "disclosure",
        skin === "section" && "grid grid-rows-[minmax(var(--section-label-height),auto)_auto]",
        note && "text-fixed-metadata leading-[calc(1/0.75)] text-muted",
        className
      )}
      data-align={align === "center" ? "center" : undefined}
      data-skin={skin}
      data-chevron={chevron}
    >
      {Heading === undefined ? (
        head
      ) : (
        <Heading className="disclosure__heading type-[inherit]">{head}</Heading>
      )}
      <Collapse open={open} mode="height" lazy={lazy}>
        <div id={bodyId} className={clsx("disclosure__body", note && "mt-1", bodyClassName)}>
          {children}
        </div>
      </Collapse>
    </Collapsible.Root>
  );
}

type DisclosureSkin = "trail" | "section";
type DisclosureMetaPosition = "end" | "label";
type DisclosureChevron = "end" | "label";
