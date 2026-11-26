import { CapabilityCard } from "@/features/chat/components/CapabilityCard";
import { RedirectCard } from "@/features/chat/components/RedirectCard";
import type { ActivityItem } from "@/stores";
import type {
  ConversationExtensionKey,
  ConversationExtensionMap
} from "@/stores/tool-result-extensions";
import type { Nullable } from "@/stores/activity-types";
import type { ReactNode } from "react";

export interface ConversationCardOf<K extends ConversationExtensionKey> {
  readonly key: K;
  readonly id: string;
  readonly value: ConversationExtensionMap[K];
}

export type ConversationCard = ConversationCardOf<ConversationExtensionKey>;

export const CARDS: {
  readonly [K in ConversationExtensionKey]: (card: ConversationCardOf<K>) => ReactNode;
} = {
  capabilityProposal: ({ id, value }) => <CapabilityCard toolCallId={id} proposal={value} />,
  navigationRequest: ({ id, value }) => <RedirectCard toolCallId={id} request={value} />,
  chatSent: () => null
};

const CONVERSATION_CARD_KEYS = Object.keys(CARDS) as ReadonlyArray<ConversationExtensionKey>;

export function conversationCardsOf(item: ActivityItem): ConversationCard[] {
  return CONVERSATION_CARD_KEYS.flatMap((key) => cardOf(item, key) ?? []);
}

function cardOf<K extends ConversationExtensionKey>(
  item: ActivityItem,
  key: K
): ConversationCardOf<K> | undefined {
  const extensions: Nullable<ConversationExtensionMap> = item;
  const value = extensions[key];
  return value === null ? undefined : { key, id: item.id, value };
}
