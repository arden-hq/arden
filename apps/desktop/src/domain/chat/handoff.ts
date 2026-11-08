import { isAgentInstruction } from "@arden-hq/protocol/views";
import type { UiMessage } from "@/stores/types";
import { appDestinationHref } from "@/lib/navigation/appDestination";

export interface HandoffSource {
  readonly sessionRef: string;
  readonly displayName?: string | undefined;
}

export function handoffSource(message: UiMessage | undefined): HandoffSource | null {
  if (message?.role !== "user" || message.forwardedFrom !== undefined) return null;
  if (message.fromChat !== undefined) return message.fromChat;
  const interaction = message.interaction;
  if (!isAgentInstruction(interaction) || interaction === undefined) return null;
  return {
    sessionRef: interaction.from.id,
    displayName: interaction.from.display_name ?? undefined
  };
}

const BARE_CHAT_REF_RE = /(?<![@/\w~-])([a-z0-9]+(?:-[a-z0-9]+)*~[a-z0-9]{6})(?![\w~-])/g;

const escapeLabel = (text: string): string => text.replace(/[\\[\]]/g, "\\$&");

export function bareChatRefs(text: string): ReadonlySet<string> {
  const refs = new Set<string>();
  for (const match of text.matchAll(BARE_CHAT_REF_RE)) if (match[1]) refs.add(match[1]);
  return refs;
}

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
    const wrapped = text[start - 1] === "(" && text[end] === ")";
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
