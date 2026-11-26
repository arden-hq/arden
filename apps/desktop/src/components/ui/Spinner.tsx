import clsx from "clsx";
import { Loader2 } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export function Spinner({
  size = ICON.SM,
  label,
  delay = true,
  tone = "muted",
  className
}: {
  readonly size?: number;
  readonly label?: string;
  readonly delay?: boolean;
  readonly tone?: SpinnerTone;
  readonly className?: string;
}): React.JSX.Element {
  const glyph = <Loader2 size={size} spin="loader" />;
  const classes = clsx(
    "inline-flex",
    tone === SPINNER_TONE.muted && "text-muted",
    delay && "loading-reveal",
    className
  );
  if (label === undefined)
    return (
      <span aria-hidden className={classes}>
        {glyph}
      </span>
    );
  return (
    <span role="status" className={classes}>
      {glyph}
      <span className="sr-only">{label}</span>
    </span>
  );
}

const SPINNER_TONE = { muted: "muted", current: "current" } as const;
type SpinnerTone = (typeof SPINNER_TONE)[keyof typeof SPINNER_TONE];
