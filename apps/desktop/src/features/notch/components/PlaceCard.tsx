import type { MobileConversation } from "@arden-hq/protocol/mobile";
import { NotchInfo, NotchSaid, NotchTalk } from "@/components/layout/NotchParts";
import { chatNow, talkLines, type NotchPlace, type NotchSent } from "../lib/notchView";
import { Composer } from "./Composer";

/**
 * One place, open. The short card: its name, what Arden is doing, Arden's last line. The
 * chat: the whole conversation. The composer is the same field in both, so a message sent
 * from the short card opens the chat with the keys still in it.
 */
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
  /** The messages sent from here that the engine does not list yet. */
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
        // The conversation arrives after the chat opens: its lines are then all old ones.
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
