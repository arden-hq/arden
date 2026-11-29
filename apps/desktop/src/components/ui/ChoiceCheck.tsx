import { Check } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export function ChoiceCheck(): React.JSX.Element {
  return <Check size={ICON.SM} aria-hidden data-choice-check="" className="flex-none text-ink" />;
}
