import clsx from "clsx";
import { BlurSwap } from "@/components/ui/BlurSwap";

export function PeekRowLine({
  text,
  tone,
  title
}: {
  text: string;
  tone: "muted" | "bad";
  title?: string;
}) {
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
