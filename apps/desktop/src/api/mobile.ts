import {
  mobileDecoders,
  mobileRoutes,
  type MobileConversation,
  type MobileHome,
  type MobileSpaces
} from "@arden-hq/protocol/mobile";
import { apiDecoded, apiJson } from "@/api/core";

export const fetchMobileHome = (): Promise<MobileHome> => apiJson<MobileHome>(mobileRoutes.home);

export const fetchMobileSpaces = (): Promise<MobileSpaces> =>
  apiDecoded(mobileRoutes.spaces, mobileDecoders.spaces);

export const fetchMobileConversation = (sessionId: string): Promise<MobileConversation> =>
  apiJson<MobileConversation>(mobileRoutes.conversation(sessionId));
