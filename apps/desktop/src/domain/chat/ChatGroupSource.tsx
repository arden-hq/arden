import type { ReactNode } from "react";
import type { ChatGroupMark } from "./chatGroups";
import { ChatGroupSourceContext } from "./chatGroupSourceContext";

export function ChatGroupSource({
  mark,
  children
}: {
  mark: ChatGroupMark;
  children: ReactNode;
}): React.JSX.Element {
  return <ChatGroupSourceContext.Provider value={mark}>{children}</ChatGroupSourceContext.Provider>;
}
