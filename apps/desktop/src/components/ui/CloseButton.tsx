import { X } from "@/components/icons";
import { Button, type ButtonProps } from "@/components/ui/Button";
import { ICON } from "@/lib/theme/icons";

const CLOSE_GLYPH = { xs: ICON.XS, sm: ICON.SM } as const;
type CloseGlyph = keyof typeof CLOSE_GLYPH;

interface CloseButtonProps extends Omit<ButtonProps, "leadingIcon" | "trailingIcon"> {
  glyph?: CloseGlyph | undefined;
  label?: string | undefined;
}

export function CloseButton({
  glyph = "xs",
  label,
  children,
  ...rest
}: CloseButtonProps): React.JSX.Element {
  return (
    <Button aria-label={label} {...rest}>
      {children}
      <X size={CLOSE_GLYPH[glyph]} aria-hidden />
    </Button>
  );
}
