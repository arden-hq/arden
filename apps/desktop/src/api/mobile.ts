import {
  mobileDecoders,
  mobileRoutes,
  type MobileConversation,
  type MobileHome,
  type MobileSpaces
} from "@arden-hq/protocol/mobile";
import { apiDecoded } from "@/api/core";

export const fetchMobileHome = (): Promise<MobileHome> =>
  apiDecoded(mobileRoutes.home, mobileDecoders.home);

export const fetchMobileSpaces = (): Promise<MobileSpaces> =>
  apiDecoded(mobileRoutes.spaces, mobileDecoders.spaces);

export const fetchMobileConversation = (sessionId: string): Promise<MobileConversation> =>
  apiDecoded(mobileRoutes.conversation(sessionId), mobileDecoders.conversation);
