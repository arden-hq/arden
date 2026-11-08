import { ComposerRailItem } from "@/features/chat/components/ComposerRailItem";

export function ComposerEditingBanner({ onCancel }: { onCancel: () => void }) {
  return (
    <ComposerRailItem tone="accent" onClose={onCancel} closeLabel="Cancel edit">
      <span className="font-medium">Edit message</span>
    </ComposerRailItem>
  );
}
