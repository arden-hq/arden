// The fields every endpoint form shares: the Service switch, the Key field and the check line.
// The search/decision form (EndpointFormBlock, inline in its card) and the model server
// dialog (ModelServerDialog) compose these, so the two forms cannot drift apart.
import type { ChangeEvent, ReactNode } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { createTabs } from "@/components/ui/Tabs";
import type { CheckWords } from "@/features/settings/lib/endpointCheck";

const { Tabs, Tab } = createTabs<string>();

export function ServiceSwitch<S extends string>({
  services,
  labels,
  value,
  onChange
}: {
  services: ReadonlyArray<S>;
  labels: Record<S, string>;
  value: S;
  onChange: (service: S) => void;
}): React.JSX.Element {
  return (
    <LabeledField label="Service">
      <Tabs
        variant="segmented"
        size="sm"
        fill
        value={value}
        label="Service"
        onChange={(next) => {
          const service = services.find((candidate) => candidate === next);
          if (service !== undefined) onChange(service);
        }}
      >
        {services.map((service) => (
          <Tab key={service} value={service}>
            {labels[service]}
          </Tab>
        ))}
      </Tabs>
    </LabeledField>
  );
}

/**
 * The key, never shown back. `keeps`: a saved key goes with the next check unless one is
 * typed. `optional`: the service may take no key.
 */
export function KeyField({
  value,
  keeps,
  optional = false,
  autoFocus = false,
  onChange
}: {
  value: string;
  keeps: boolean;
  optional?: boolean;
  /** The form opens on this field. */
  autoFocus?: boolean;
  onChange: (key: string) => void;
}): React.JSX.Element {
  return (
    <Input
      label="Key"
      autoFocus={autoFocus}
      size="sm"
      type="password"
      placeholder={keyPlaceholder({ keeps, optional })}
      value={value}
      onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.currentTarget.value)}
    />
  );
}

function keyPlaceholder({ keeps, optional }: { keeps: boolean; optional: boolean }): string {
  if (keeps) return "Saved. Paste a new key to replace it.";
  return optional ? "Paste the key (optional)" : "Paste the key";
}

/** A form's one line about its check: what is missing, "Checking…", or the result. */
export function CheckLine({ words }: { words: CheckWords | undefined }): React.JSX.Element {
  return (
    <div className="model-check-line">
      <BlurSwap swapKey={words === undefined ? "" : `${words.tone}${words.text}`}>
        {checkText(words)}
      </BlurSwap>
    </div>
  );
}

function checkText(words: CheckWords | undefined): ReactNode {
  if (words === undefined || words.text === "") return " ";
  switch (words.tone) {
    case "hint":
      return words.text;
    case "running":
      return <span className="dp-running-text">{words.text}</span>;
    case "bad":
      return <span className="model-bad">{words.text}</span>;
  }
}
