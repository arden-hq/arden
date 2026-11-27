import "@/components/ui/choice-check.css";
import { Check } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";

export function ChoiceCheck(): React.JSX.Element {
  return <Check size={ICON.SM} aria-hidden className="choice-check flex-none text-ink" />;
}
