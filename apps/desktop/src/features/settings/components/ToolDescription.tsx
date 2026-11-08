import { ClampedText } from "@/components/ui/ClampedText";

export function ToolDescription({ text }: { text: string }) {
  return <ClampedText lines={2}>{text}</ClampedText>;
}
