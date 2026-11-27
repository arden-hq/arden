import "@/components/ui/disclosure.css";
import { useId, useState, type ReactNode, type Ref } from "react";
import clsx from "clsx";
import { ChevronRight } from "@/components/icons";
import { Collapse } from "@/components/ui/Collapse";
import type { LineEnd } from "@/components/ui/lineEnd";
import { ListRow } from "@/components/ui/ListRow";
import { ICON } from "@/lib/theme/icons";
import { type AxisAlign } from "@/lib/dom/placement";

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
    <ChevronRight aria-hidden size={ICON.SM} className="disclosure__chevron" />
  );
  const tail = (
    <span className="disclosure__tail">
      {meta}
      {arrow}
    </span>
  );
  const tailEnd: LineEnd | undefined =
    chevron === "end" && end === undefined
      ? {
          kind: "chevron",
          node: tail
        }
      : undefined;
  const rowMeta = chevron === "end" ? tail : meta;
  const head = (
    <ListRow
      as="button"
      density={density}
      sizing={metaPosition === "label" ? "content" : undefined}
      wrap={wrap}
      end={end === undefined ? tailEnd : { ...end, place: "beside" }}
      tabIndex={tabIndex}
      hang={skin !== "trail"}
      className="disclosure__head"
      aria-expanded={disabled ? undefined : open}
      aria-controls={disabled ? undefined : bodyId}
      disabled={disabled}
      tag={
        chevron === "label" ? (
          <>
            {metaPosition === "label" && <span className="list-row__meta">{meta}</span>}
            {arrow}
          </>
        ) : undefined
      }
      label={<span className="disclosure__label">{label}</span>}
      meta={tailEnd === undefined && metaPosition === "end" ? rowMeta : undefined}
      onClick={() => setOpen(!open)}
    />
  );
  const Heading = headingLevel === undefined ? undefined : (`h${headingLevel}` as const);
  return (
    <div
      ref={ref}
      className={clsx(
        "disclosure",
        note && "text-xs text-muted agent-chat-peek__context",
        className
      )}
      data-align={align === "center" ? "center" : undefined}
      data-skin={skin}
      data-chevron={chevron}
    >
      {Heading === undefined ? head : <Heading className="disclosure__heading">{head}</Heading>}
      <Collapse open={open} mode="height" lazy={lazy}>
        <div
          id={bodyId}
          className={clsx("disclosure__body", bodyClassName)}
          style={note ? { marginTop: "var(--space-1)" } : undefined}
        >
          {children}
        </div>
      </Collapse>
    </div>
  );
}

type DisclosureSkin = "trail" | "section";

type DisclosureMetaPosition = "end" | "label";

type DisclosureChevron = "end" | "label";
