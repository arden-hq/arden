import clsx from "clsx";
import { CopyGlyph } from "@/components/ui/CopyGlyph";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { useCopy, type CopySource } from "@/hooks/useCopy";
import { ICON } from "@/lib/theme/icons";

interface CopyButtonProps extends Omit<
  ButtonProps,
  | "iconOnly"
  | "iconTone"
  | "variant"
  | "tone"
  | "leadingIcon"
  | "trailingIcon"
  | "children"
  | "title"
  | "onClick"
> {
  tone?: ButtonProps["iconTone"];
  text: CopySource;
  label?: string;
  glyphSize?: number;
}

export function CopyButton({
  text,
  label = "Copy",
  glyphSize,
  className,
  tone,
  ...rest
}: CopyButtonProps): React.JSX.Element {
  const [copied, copy] = useCopy();
  return (
    <Button
      iconOnly
      iconTone={tone}
      title={copied ? "Copied" : label}
      onClick={() => void copy(text)}
      className={clsx(copied && "copied", className)}
      {...rest}
    >
      <CopyGlyph copied={copied} size={glyphSize ?? ICON.SM} checkClassName="text-ok" />
    </Button>
  );
}
