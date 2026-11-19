import { mobileDecoders, mobileRoutes } from "@arden-hq/protocol/mobile";
import { apiDecoded } from "@/api/core";

export const fetchMobileHome = () => apiDecoded(mobileRoutes.home, mobileDecoders.home);

export const fetchMobileSpaces = () => apiDecoded(mobileRoutes.spaces, mobileDecoders.spaces);

export const fetchMobileConversation = (sessionId: string) =>
  apiDecoded(mobileRoutes.conversation(sessionId), mobileDecoders.conversation);
