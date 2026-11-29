export type ChatRole = "user" | "agent" | "system" | "work";

export function chatRole(role: ChatRole): { readonly "data-chat-role": ChatRole } {
  return { "data-chat-role": role };
}
