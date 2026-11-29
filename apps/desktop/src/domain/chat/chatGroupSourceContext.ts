import { createContext } from "react";
import type { ChatGroupMark } from "./chatGroups";

export const ChatGroupSourceContext = createContext<ChatGroupMark | null>(null);
