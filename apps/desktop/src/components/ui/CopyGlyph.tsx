import { Check, Copy } from "@/components/icons";
import { IconSwap } from "@/components/ui/IconSwap";

export function CopyGlyph({
  copied,
  size,
  checkClassName
}: {
  copied: boolean;
  size: number;
  checkClassName?: string;
}): React.JSX.Element {
  return (
    <IconSwap
      state={copied ? "b" : "a"}
      iconA={<Copy size={size} />}
      iconB={<Check size={size} className={checkClassName} />}
    />
  );
}
