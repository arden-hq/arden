import type { MobileConversation } from "@arden-hq/protocol/mobile";
import { NotchInfo, NotchSaid, NotchTalk } from "@/components/layout/NotchParts";
import { chatNow, talkLines, type NotchPlace, type NotchSent } from "../lib/notchView";
import { Composer } from "./Composer";

export function PlaceCard({
  place,
  chat,
  conversation,
  sent,
  onSend,
  onStop,
  onTyping
}: {
  readonly place: NotchPlace;
  readonly chat: boolean;
  readonly conversation: MobileConversation | undefined;
  readonly sent: readonly NotchSent[];
  readonly onSend: (text: string) => Promise<void>;
  readonly onStop: () => void;
  readonly onTyping: (on: boolean) => void;
}): React.JSX.Element {
  const now = chatNow(conversation);
  return (
    <>
      <NotchInfo
        name={place.name}
        line={now.doing}
        bar={!chat && (now.doing !== undefined || place.working)}
      />
      {chat ? (
        <NotchTalk
          key={conversation === undefined ? "unread" : "read"}
          lines={talkLines(conversation, sent)}
        />
      ) : (
        now.said !== "" && <NotchSaid>{now.said}</NotchSaid>
      )}
      <Composer
        label={`Reply to ${place.name}`}
        placeholder="Reply"
        disabled={place.sessionId === undefined}
        onSend={onSend}
        onStop={now.running ? onStop : undefined}
        onTyping={onTyping}
      />
    </>
  );
}
