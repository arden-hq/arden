import { KEY } from "@/lib/dom/keys";
import { Input } from "@/components/ui/Input";
import { type KeyboardEvent, type RefObject } from "react";
import { usePresenceInert } from "@/lib/motion/presence";
import { Plus } from "@/components/icons";
import { Fact, FactAction, FactField } from "@/components/ui/FactList";
import { ICON } from "@/lib/theme/icons";
import { InlineError } from "@/components/ui/InlineError";
import { PROP_EDIT_ERROR_ID } from "@/components/ui/propertyModel";

export function AddPropertyButton({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const presence = usePresenceInert();
  return (
    <FactAction presence={presence} onClick={onOpen}>
      <Plus size={ICON.XS} aria-hidden />
      Add property
    </FactAction>
  );
}

export function AddPropertyRow({
  keyRef,
  valueRef,
  onCancel,
  onCommit,
  error
}: {
  keyRef: RefObject<HTMLInputElement | null>;
  valueRef: RefObject<HTMLInputElement | null>;
  onCancel: () => void;
  onCommit: (key: string, raw: string) => void;
  error: string | null;
}): React.JSX.Element {
  const presence = usePresenceInert();
  return (
    <Fact
      kind="chips"
      {...presence}
      label={
        <FactField>
          <Input
            size="sm"
            ref={keyRef}
            aria-label="Property name"
            aria-invalid={error !== null}
            aria-describedby={error ? PROP_EDIT_ERROR_ID : undefined}
            placeholder="key"
            autoFocus
            spellCheck={false}
          />
        </FactField>
      }
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onCancel();
      }}
      onKeyDown={(e: KeyboardEvent<HTMLDivElement>) => {
        if (e.key === KEY.escape) {
          e.stopPropagation();
          onCancel();
          return;
        }
        if (e.key !== KEY.enter) return;
        const key = keyRef.current?.value.trim() ?? "";
        if (key === "") return;
        onCommit(key, valueRef.current?.value ?? "");
      }}
    >
      <FactField>
        <Input
          size="sm"
          ref={valueRef}
          aria-label="Property value"
          placeholder="value"
          spellCheck={false}
        />
      </FactField>
      {error && <InlineError id={PROP_EDIT_ERROR_ID}>{error}</InlineError>}
    </Fact>
  );
}
