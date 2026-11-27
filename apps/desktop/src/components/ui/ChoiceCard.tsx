import type { ReactNode } from "react";
import clsx from "clsx";
import { Stack } from "@/components/layout/Layout";

type Checklist = "checklist";

type ChoiceCardGroupProps = { children: ReactNode } & (
  | { presentation: Exclude<CardPresentation, Checklist>; label: string }
  | { presentation: Checklist; title: string; checkedCount: number; totalCount: number }
);

export function ChoiceCardGroup(props: ChoiceCardGroupProps): React.JSX.Element {
  if (props.presentation === "checklist") {
    return (
      <div
        className="surface-panel [--row-pad-inline:0px] flex flex-col pt-1 px-3.5 pb-1.5"
        data-surface-level="2"
        data-choice-presentation={props.presentation}
      >
        <div className="pt-2 pb-1.5 border-b border-line">
          <Stack row nowrap spread baseline gap="hair">
            <span className="[font:var(--type-label)] font-semibold text-ink">{props.title}</span>
            <span className="[font:var(--type-meta-strong)] tabular-nums text-muted">
              {props.checkedCount} of {props.totalCount}
            </span>
          </Stack>
        </div>
        {props.children}
      </div>
    );
  }
  return (
    <div
      className={clsx(
        "grid",
        props.presentation === "visual"
          ? "grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-3"
          : "grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] gap-2.5"
      )}
      data-choice-presentation={props.presentation}
      role="radiogroup"
      aria-label={props.label}
    >
      {props.children}
    </div>
  );
}

type ChoiceCardProps = {
  checked: boolean;
  disabled: boolean;
  title: string;
  detail?: string | undefined;
  onClick: () => void;
} & (
  | { presentation: "visual"; media: ReactNode; badge?: ReactNode }
  | { presentation: "option"; icon: ReactNode; badge?: ReactNode }
  | { presentation: Checklist; time?: string | undefined }
);

export function ChoiceCard(props: ChoiceCardProps): React.JSX.Element {
  const checklist = props.presentation === "checklist";
  const copy = (
    <>
      <span
        className={clsx(
          "[font:var(--type-label)] text-ink",
          checklist
            ? "transition-colors duration-fast ease-out group-aria-[checked=true]/card:text-muted group-aria-[checked=true]/card:line-through group-aria-[checked=true]/card:decoration-muted"
            : "font-semibold"
        )}
      >
        {props.title}
      </span>
      {props.detail ? (
        <span className="[font:var(--type-meta)] text-muted">{props.detail}</span>
      ) : null}
    </>
  );
  const mark = (
    <span
      className={clsx(
        "choice-card__mark shadow-[inset_0_0_0_1.5px_var(--line-strong)] transition-[box-shadow,background-color] duration-fast ease-out group-aria-[checked=true]/card:bg-accent",
        checklist
          ? "mt-0.5 size-4.5 rounded-tag grid place-items-center group-aria-[checked=true]/card:shadow-none group-aria-[checked=true]/card:after:content-[''] group-aria-[checked=true]/card:after:size-full group-aria-[checked=true]/card:after:bg-[var(--on-accent)] group-aria-[checked=true]/card:after:[mask:var(--tick-mask)_center/contain_no-repeat] group-aria-[checked=true]/card:after:[animation:choice-card-check_var(--motion-snap)_var(--smooth-out)_both]"
          : "size-4 rounded-full group-aria-[checked=true]/card:shadow-[inset_0_0_0_4px_var(--panel),0_0_0_1.5px_var(--accent)]"
      )}
      aria-hidden
    />
  );
  return (
    <button
      className={clsx(
        "choice-card group/card my-0 text-inherit [font:inherit] text-left cursor-default",
        checklist
          ? "py-2.5 grid grid-cols-[18px_3.5rem_minmax(0,1fr)] items-start gap-3"
          : "surface-panel appearance-none border-0 flex flex-col active:scale-[var(--press-scale-subtle)] aria-[checked=true]:shadow-[var(--surface-depth),0_0_0_1.5px_var(--accent)]",
        props.presentation === "visual" && "p-0 overflow-hidden",
        props.presentation === "option" &&
          "gap-1 py-3 px-3.5 items-start [&>.layout-stack:first-child+*]:mt-1 [&>.badge]:mt-1"
      )}
      data-surface-level={checklist ? undefined : "2"}
      data-choice-presentation={props.presentation}
      type="button"
      role={checklist ? "checkbox" : "radio"}
      aria-checked={props.checked}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.presentation === "visual" && (
        <>
          <span className="block aspect-4/3 bg-[var(--image-slot)] overflow-hidden [&_img]:block [&_img]:size-full [&_img]:max-w-none [&_img]:rounded-none [&_img]:shadow-none [&_img]:object-cover [&_img]:transition-transform [&_img]:duration-[var(--motion-slow)] [&_img]:ease-out group-hover/card:[&_img]:scale-[1.03]">
            {props.media}
          </span>
          <span className="flex flex-col gap-1 py-3 px-3.5 [&>.badge]:self-start">
            {props.badge}
            {copy}
          </span>
        </>
      )}
      {props.presentation === "option" && (
        <>
          <Stack row nowrap spread fill gap="hair">
            <span className="grid place-items-center size-[var(--control-size-sm)] rounded-control text-ink-soft bg-fill-hover">
              {props.icon}
            </span>
            {mark}
          </Stack>
          {copy}
          {props.badge}
        </>
      )}
      {checklist && (
        <>
          {mark}
          {props.time ? (
            <span className="pt-0.5 [font:var(--type-meta-strong)] tabular-nums text-muted">
              {props.time}
            </span>
          ) : null}
          <span className="flex flex-col col-start-3 min-w-0">{copy}</span>
        </>
      )}
    </button>
  );
}

type CardPresentation = "visual" | "option" | "checklist";
