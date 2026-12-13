import {
  mailDecoders,
  mailRequests,
  mailRoute,
  type MailCard,
  type MailList,
  type MailChange
} from "@arden-hq/protocol/sessions/mail";
import { apiDecoded } from "@/api/core";

export const listMail = (sessionId: string, signal?: AbortSignal): Promise<MailList> =>
  apiDecoded(mailRoute(sessionId), mailDecoders.list, { signal });
export const changeMail = (sessionId: string, input: MailChange): Promise<MailCard> =>
  apiDecoded(mailRoute(sessionId), mailDecoders.change, {
    method: "POST",
    body: mailRequests.change(input)
  });
