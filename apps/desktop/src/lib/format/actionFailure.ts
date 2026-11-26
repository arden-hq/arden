import { isRecord } from "@arden-hq/std/json";
import { cutText, firstLine } from "@arden-hq/std/text";
import { DOM_EXCEPTION_NAME, FETCH_ERROR_MESSAGE } from "@/lib/dom/domErrors";

const REFUSALS = new Set([400, 403, 404, 409, 410, 422, 423]);
const MAX_REASON = 200;

function failureReason(error: unknown, { refused }: { refused?: string } = {}): string {
  if (!(error instanceof Error)) return "Something went wrong. Try again.";
  const status = statusOf(error);
  const said = plainLine(error.message);
  if (status !== undefined && REFUSALS.has(status)) {
    const reason = said === undefined ? statusWords(status, { advice: false }) : sentence(said);
    return refused === undefined ? reason : `${reason} ${sentence(refused)}`;
  }
  if (status !== undefined) {
    return said === undefined ? statusWords(status) : `${sentence(said)} Try again.`;
  }
  if (
    error.name === DOM_EXCEPTION_NAME.abortError ||
    error.name === DOM_EXCEPTION_NAME.timeoutError
  ) {
    return "Arden took too long to answer. Try again.";
  }
  if (error.message.startsWith("Request timed out")) {
    return "Arden took too long to answer. Try again.";
  }
  if (error.message === FETCH_ERROR_MESSAGE.failedToFetch)
    return "Couldn’t reach Arden. Try again.";
  return said === undefined ? "Something went wrong. Try again." : sentence(said);
}

export function reportActionFailure(
  action: string,
  error: unknown,
  {
    context,
    refused
  }: { context?: Readonly<Record<string, unknown>> | undefined; refused?: string } = {}
): string {
  console.warn(`[arden] ${action} failed`, { ...context, error });
  return failureReason(error, refused === undefined ? {} : { refused });
}

function statusOf(error: Error): number | undefined {
  const value: unknown = isRecord(error) ? error.status : undefined;
  return typeof value === "number" ? value : undefined;
}

function plainLine(message: string): string | undefined {
  const line = firstLine(message);
  if (line === "" || bareStatus(line) !== undefined || line.startsWith("<")) return undefined;
  return cutText(line, MAX_REASON);
}

const BARE_STATUS = /^HTTP (\d{3})$/;

export function bareStatus(message: string): number | undefined {
  const status = BARE_STATUS.exec(message.trim())?.[1];
  return status === undefined ? undefined : Number(status);
}

export function statusWords(status: number, { advice = true }: { advice?: boolean } = {}): string {
  if (status >= 500) {
    return advice
      ? "Arden couldn’t finish that right now. Try again in a moment."
      : "Arden couldn’t finish that right now.";
  }
  switch (status) {
    case 401:
    case 403:
      return "Arden isn’t allowed to do that.";
    case 404:
    case 410:
      return "It no longer exists.";
    case 409:
    case 423:
      return advice
        ? "It changed or is busy right now. Try again."
        : "It changed or is busy right now.";
    default:
      return advice ? "Arden couldn’t do that. Try again." : "Arden couldn’t do that.";
  }
}

function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}
