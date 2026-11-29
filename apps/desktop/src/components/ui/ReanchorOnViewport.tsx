import { useReanchor } from "@/hooks/useReanchor";

export function ReanchorOnViewport({ onReposition }: { onReposition: () => void }): null {
  useReanchor({ active: true, onReposition });
  return null;
}
