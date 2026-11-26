import type { ReactNode } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { StatusMark } from "@/components/ui/StatusMark";
import { SettingsDataRow } from "@/features/settings/components/SettingsPage";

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
