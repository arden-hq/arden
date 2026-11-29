import { errorMessage } from "@arden-hq/std/errors";
import { bareStatus, statusWords } from "@/lib/format/actionFailure";

const DECODER_MESSAGE = /^Invalid [a-z0-9 -]+ (response|route|request|event)(?::|$)/iu;

export function userErrorText(error: unknown, fallback?: string): string {
  const message = errorMessage(error, fallback);
  if (DECODER_MESSAGE.test(message)) return "Couldn’t read the reply. Try again.";
  const status = error instanceof Error ? bareStatus(message) : undefined;
  return status === undefined ? message : statusWords(status);
}
