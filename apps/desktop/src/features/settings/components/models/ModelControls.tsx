import type { ChangeEvent, ReactNode } from "react";
import { Text } from "@/components/layout/Text";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { Input } from "@/components/ui/Input";
import { StatusMark } from "@/components/ui/StatusMark";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";
import { CHECK_WORDS_TONE, type CheckWords } from "@/lib/models/endpointCheck";

export function ModelStatus({
  word,
  tone
}: {
  word: string;
  tone?: "warn" | "bad" | undefined;
}): React.JSX.Element {
  return (
    <BlurSwap swapKey={`${tone ?? ""}${word.replace(/\d+%$/, "%")}`}>
      <StatusMark kind="word" tone={tone}>
        {word}
      </StatusMark>
    </BlurSwap>
  );
}

export function ModelRow({
  title,
  sub,
  status,
  end
}: {
  title: string;
  sub: ReactNode;
  status?: ReactNode;
  end?: ReactNode;
}): React.JSX.Element {
  return <SettingsDataRow columns="model" title={title} sub={sub} cell={status} end={end} />;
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
  let placeholder = optional ? "Paste the key (optional)" : "Paste the key";
  if (keeps) placeholder = "Saved. Paste a new key to replace it.";
  return (
    <Input
      label="Key"
      autoFocus={autoFocus}
      size="sm"
      type="password"
      placeholder={placeholder}
      value={value}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.currentTarget.value)}
    />
  );
}

export function CheckLine({ words }: { words: CheckWords | undefined }): React.JSX.Element {
  let text: ReactNode = " ";
  if (words !== undefined && words.text !== "") {
    if (words.tone === CHECK_WORDS_TONE.hinted) text = words.text;
    else if (words.tone === CHECK_WORDS_TONE.running)
      text = <span className="dp-running-text">{words.text}</span>;
    else
      text = (
        <Text as="span" size="label" tone="bad">
          {words.text}
        </Text>
      );
  }
  return (
    <Text as="div" size="label" tone="muted" fill>
      <BlurSwap swapKey={words === undefined ? "" : `${words.tone}${words.text}`}>{text}</BlurSwap>
    </Text>
  );
}
