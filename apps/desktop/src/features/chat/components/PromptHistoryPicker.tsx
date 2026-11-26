import { useRef } from "react";
import { History } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import {
  ComposerPickerLayout,
  ComposerPickerSection
} from "@/components/layout/ComposerPickerLayout";
import { PickerRow } from "@/components/ui/PickerRow";
import { PickerFooter } from "@/features/chat/components/CommandPicker";
import { useOverlayFootprint } from "@/lib/dom/overlayFootprint";

export function PromptHistoryPicker({
  prompts,
  index,
  setIndex,
  onSelect
}: {
  prompts: ReadonlyArray<string>;
  index: number;
  setIndex: (index: number) => void;
  onSelect: (prompt: string) => void;
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);
  useOverlayFootprint(rootRef, true);
  return (
    <ComposerPickerLayout ref={rootRef}>
      <ComposerPickerSection>
        {prompts.map((prompt, i) => (
          <PickerRow
            key={prompt}
            active={i === index}
            onMouseDown={(e) => {
              e.preventDefault();
              onSelect(prompt);
            }}
            onMouseMove={() => setIndex(i)}
            quiet
            lead={<History size={ICON.XS} />}
          >
            <span className="text-sm text-ink truncate min-w-0 flex-1 text-left" title={prompt}>
              {prompt}
            </span>
          </PickerRow>
        ))}
      </ComposerPickerSection>
      <PickerFooter action="use" />
    </ComposerPickerLayout>
  );
}
