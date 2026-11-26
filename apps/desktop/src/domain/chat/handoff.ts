import { ACTOR_NAME } from "@arden-hq/protocol/chat";
import { UI_ROLE } from "@/stores/message-types";
import { isAgentInstruction } from "@arden-hq/protocol/views";
import type { UiMessage } from "@/stores/message-types";
import { appDestinationHref } from "@/lib/navigation/appDestination";

export interface HandoffSource {
  readonly sessionRef: string;
  readonly displayName: string | null;
}

export function handoffSource(message: UiMessage | undefined): HandoffSource | null {
  if (message?.role !== UI_ROLE.user || message.forwardedFrom !== null) return null;
  if (message.fromChat !== null)
    return { sessionRef: message.fromChat.sessionRef, displayName: null };
  const sender = message.sender;
  if (sender === null || !isAgentInstruction(sender, undefined)) return null;
  return {
    sessionRef: sender.from.id,
    displayName: sender.from.name.kind === ACTOR_NAME.named ? sender.from.name.text : null
  };
}

const BARE_CHAT_REF_RE = /(?<![@/\w~-])([a-z0-9]+(?:-[a-z0-9]+)*~[a-z0-9]{6})(?![\w~-])/g;

const escapeLabel = (text: string): string => text.replace(/[\\[\]]/g, "\\$&");

export function bareChatRefs(text: string): ReadonlySet<string> {
  const refs = new Set<string>();
  for (const match of text.matchAll(BARE_CHAT_REF_RE)) if (match[1]) refs.add(match[1]);
  return refs;
}

const PAREN: Readonly<Record<"open" | "close", string>> = { open: "(", close: ")" };

export function linkChatRefs(text: string, nameOf: (ref: string) => string | undefined): string {
  let out = "";
  let cursor = 0;
  for (const match of text.matchAll(BARE_CHAT_REF_RE)) {
    const ref = match[1];
    const name = ref === undefined ? undefined : nameOf(ref)?.trim();
    if (ref === undefined || !name) continue;
    const link = `[${escapeLabel(name)}](${appDestinationHref({ kind: "session", session_ref: ref })})`;
    let start = match.index;
    let end = start + ref.length;
    const wrapped = text[start - 1] === PAREN.open && text[end] === PAREN.close;
    if (wrapped) {
      const before = text.slice(cursor, start - 1).replace(/\s+$/, "");
      if (before.toLowerCase().endsWith(name.toLowerCase())) {
        start = cursor + before.length - name.length;
        end += 1;
      }
    }
    out += text.slice(cursor, start) + link;
    cursor = end;
  }
  return out + text.slice(cursor);
}
