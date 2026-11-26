import type { ChangeEvent, ReactNode } from "react";
import { Text } from "@/components/layout/Text";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Input } from "@/components/ui/Input";
import { LabeledField } from "@/components/ui/LabeledField";
import { createTabs } from "@/components/ui/Tabs";
import { type CheckWords, CHECK_WORDS_TONE } from "@/features/settings/lib/endpointCheck";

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

export function CheckLine({ words }: { words: CheckWords | undefined }): React.JSX.Element {
  return (
    <Text as="div" size="label" tone="muted" fill>
      <BlurSwap swapKey={words === undefined ? "" : `${words.tone}${words.text}`}>
        {checkText(words)}
      </BlurSwap>
    </Text>
  );
}

function checkText(words: CheckWords | undefined): ReactNode {
  if (words === undefined || words.text === "") return " ";
  switch (words.tone) {
    case CHECK_WORDS_TONE.hinted:
      return words.text;
    case CHECK_WORDS_TONE.running:
      return <span className="dp-running-text">{words.text}</span>;
    case CHECK_WORDS_TONE.bad:
      return (
        <Text as="span" size="label" tone="bad">
          {words.text}
        </Text>
      );
  }
}
