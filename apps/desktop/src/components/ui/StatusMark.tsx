import "@/components/layout/overhang.css";
import type { ReactNode } from "react";
import clsx from "clsx";
import type { StatusTone } from "@/lib/theme/statusTone";

interface DotProps {
  kind: "dot";
  tone?: StatusTone | undefined;
  ringed?: boolean;
  corner?: boolean;
  live?: boolean;
  label?: string;
  className?: string;
}

interface WordProps {
  kind: "word";
  tone?: StatusTone | undefined;
  children: ReactNode;
  title?: string | undefined;
  live?: boolean;
  className?: string;
}

interface GlyphProps {
  kind: "glyph";
  tone?: StatusTone | undefined;
  children: ReactNode;
  label?: string;
  className?: string;
}

type StatusMarkProps = DotProps | WordProps | GlyphProps;

const TONE_BG: Record<StatusTone, string> = {
  neutral: "bg-muted",
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  accent: "bg-accent",
  ink: "bg-ink",
  quiet: "bg-whisper"
};

const TONE_TEXT: Record<StatusTone, string> = {
  neutral: "text-muted",
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  accent: "text-accent",
  ink: "text-ink",
  quiet: "text-whisper"
};

export function StatusMark(props: StatusMarkProps): React.JSX.Element {
  const tone = props.tone ?? "neutral";
  if (props.kind === "dot") {
    return (
      <span
        className={clsx(
          "status-mark inline-block size-1.5 flex-none rounded-full",
          TONE_BG[tone],
          props.ringed && "shadow-[0_0_0_2px_var(--status-ground,var(--panel))]",
          props.className
        )}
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
  if (props.kind === "word") {
    return (
      <span
        className={clsx(
          "status-mark inline-flex items-center [font:var(--type-control)] whitespace-nowrap",
          TONE_TEXT[tone],
          props.className
        )}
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
      className={clsx("status-mark inline-flex flex-none", TONE_TEXT[tone], props.className)}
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
