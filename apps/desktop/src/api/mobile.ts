import {
  mobileRoutes,
  type MobileConversation,
  type MobileHome,
  type MobileSpaces
} from "@arden-hq/protocol/mobile";
import { apiJson } from "@/api/core";

export const fetchMobileHome = (): Promise<MobileHome> => apiJson<MobileHome>(mobileRoutes.home);

export const fetchMobileSpaces = (): Promise<MobileSpaces> =>
  apiJson<MobileSpaces>(mobileRoutes.spaces);

export const fetchMobileConversation = (sessionId: string): Promise<MobileConversation> =>
  apiJson<MobileConversation>(mobileRoutes.conversation(sessionId));
