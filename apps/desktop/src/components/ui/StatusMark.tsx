import "@/components/layout/overhang.css";
import type { ReactNode } from "react";
import clsx from "clsx";
import type { StatusTone } from "@/lib/theme/statusTone";

const STATUS_MARK_KIND = {
  dot: "dot",
  word: "word",
  glyph: "glyph"
} as const;

interface DotProps {
  kind: typeof STATUS_MARK_KIND.dot;
  tone?: StatusTone | undefined;
  ringed?: boolean;
  corner?: boolean;
  live?: boolean;
  label?: string;
  className?: string;
}

interface WordProps {
  kind: typeof STATUS_MARK_KIND.word;
  tone?: StatusTone | undefined;
  children: ReactNode;
  title?: string | undefined;
  live?: boolean;
  className?: string;
}

interface GlyphProps {
  kind: typeof STATUS_MARK_KIND.glyph;
  tone?: StatusTone | undefined;
  children: ReactNode;
  label?: string;
  className?: string;
}

type StatusMarkProps = DotProps | WordProps | GlyphProps;

export function StatusMark(props: StatusMarkProps): React.JSX.Element {
  const tone = props.tone ?? "neutral";
  if (props.kind === STATUS_MARK_KIND.dot) {
    return (
      <span
        className={clsx("status-mark", props.className)}
        data-kind="dot"
        data-tone={tone}
        data-ringed={props.ringed || undefined}
        data-overhang={props.corner ? "corner" : undefined}
        data-live={props.live || undefined}
        role={props.label === undefined ? undefined : "img"}
        aria-label={props.label}
        aria-hidden={props.label === undefined || undefined}
      />
    );
  }
  if (props.kind === STATUS_MARK_KIND.word) {
    return (
      <span
        className={clsx("status-mark", props.className)}
        data-kind="word"
        data-tone={tone}
        title={props.title}
        role={props.live ? "status" : undefined}
        aria-live={props.live ? "polite" : undefined}
      >
        {props.children}
      </span>
    );
  }
  return (
    <span
      className={clsx("status-mark", props.className)}
      data-kind="glyph"
      data-tone={tone}
      role={props.label === undefined ? undefined : "img"}
      aria-label={props.label}
      title={props.label}
      aria-hidden={props.label === undefined || undefined}
    >
      {props.children}
    </span>
  );
}
