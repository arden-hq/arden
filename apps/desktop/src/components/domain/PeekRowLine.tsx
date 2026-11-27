import clsx from "clsx";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { type TextTone } from "@/lib/theme/textTone";

export function PeekRowLine({
  text,
  tone,
  title
}: {
  text: string;
  tone: TextTone;
  title?: string;
}): React.JSX.Element {
  return (
    <span
      className={clsx(
        "flex min-w-0 text-xs font-normal",
        tone === "bad" ? "text-bad" : "text-muted"
      )}
      title={title}
    >
      <BlurSwap swapKey={text} className="min-w-0">
        <span className="truncate">{text}</span>
      </BlurSwap>
    </span>
  );
}
