export const CHAT_ROLE = {
  user: "user",
  agent: "agent",
  system: "system",
  work: "work"
} as const;

export type ChatRole = (typeof CHAT_ROLE)[keyof typeof CHAT_ROLE];

export function chatRole(role: ChatRole): { readonly "data-chat-role": ChatRole } {
  return { "data-chat-role": role };
}
