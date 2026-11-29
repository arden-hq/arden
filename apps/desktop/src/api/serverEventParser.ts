import { isKnownServerEventType } from "@arden-hq/protocol";
import { decodeJsonText } from "@/lib/data/jsonText";

const MAX_EVENT_CHARS = 10 * 1024 * 1024;
const LINE_BREAK = /\r\n|\r|\n/g;
const CARRIAGE_RETURN = "\r";

const STREAM_FAILURE_EVENT = "effect/httpapi/stream/failure";

export class ServerStreamFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerStreamFailureError";
  }
}

export interface ServerEventParser {
  readonly push: (chunk: Uint8Array) => ReadonlyArray<unknown>;
  readonly end: () => ReadonlyArray<unknown>;
}

export function createServerEventParser({
  onUnknownEvent
}: {
  onUnknownEvent: (frame: { id?: string; event: string; type: string }) => void;
}): ServerEventParser {
  const decoder = new TextDecoder();
  let pending: string[] = [];
  let pendingChars = 0;
  let skipLineFeed = false;
  let started = false;
  let lastEventId: string | undefined;
  let eventName: string | undefined;
  let data: string | undefined;

  const dispatch = (out: unknown[]): void => {
    const event = eventName || "message";
    const text = data;
    eventName = undefined;
    data = undefined;
    if (text === undefined) return;
    if (event === STREAM_FAILURE_EVENT) {
      throw new ServerStreamFailureError("The event stream failed");
    }
    const payload: unknown = decodeJsonText(text);
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("type" in payload) ||
      typeof payload.type !== "string"
    ) {
      throw new Error(`Invalid server event: ${event} has no type`);
    }
    if (!isKnownServerEventType(payload.type)) {
      onUnknownEvent({
        ...(lastEventId === undefined ? {} : { id: lastEventId }),
        event,
        type: payload.type
      });
      return;
    }
    if (event !== payload.type) {
      throw new Error(`Invalid server event: frame ${event} carries ${payload.type}`);
    }
    if (
      lastEventId !== undefined &&
      "seq" in payload &&
      payload.seq !== undefined &&
      lastEventId !== String(payload.seq)
    ) {
      throw new Error(`Invalid server event: id ${lastEventId} carries seq ${String(payload.seq)}`);
    }
    out.push(payload);
  };

  const line = (text: string, out: unknown[]): void => {
    if (text === "") {
      dispatch(out);
      return;
    }
    if (text.startsWith(":")) return;
    const colon = text.indexOf(":");
    const field = colon < 0 ? text : text.slice(0, colon);
    const value =
      colon < 0 ? "" : text.slice(text.charCodeAt(colon + 1) === 32 ? colon + 2 : colon + 1);
    switch (field) {
      case "data":
        data = data === undefined ? value : `${data}\n${value}`;
        return;
      case "event":
        eventName = value;
        return;
      case "id":
        if (!value.includes("\u0000")) lastEventId = value;
        return;
    }
  };

  const feed = (text: string): ReadonlyArray<unknown> => {
    let start = 0;
    if (!started && text.length > 0) {
      started = true;
      if (text.charCodeAt(0) === 0xfeff) start = 1;
    }
    if (skipLineFeed && start < text.length) {
      skipLineFeed = false;
      if (text.charCodeAt(start) === 10) start += 1;
    }
    const out: unknown[] = [];
    LINE_BREAK.lastIndex = start;
    for (let match = LINE_BREAK.exec(text); match !== null; match = LINE_BREAK.exec(text)) {
      const piece = text.slice(start, match.index);
      line(pending.length === 0 ? piece : pending.join("") + piece, out);
      pending = [];
      pendingChars = 0;
      start = match.index + match[0].length;
      if (match[0] === CARRIAGE_RETURN && start === text.length) skipLineFeed = true;
    }
    if (start < text.length) {
      pending.push(text.slice(start));
      pendingChars += text.length - start;
    }
    if (pendingChars + (data?.length ?? 0) > MAX_EVENT_CHARS) {
      throw new Error(`Server event exceeds ${MAX_EVENT_CHARS} characters`);
    }
    return out;
  };

  return {
    push: (chunk) => feed(decoder.decode(chunk, { stream: true })),
    end: () => feed(`${decoder.decode()}\n\n`)
  };
}
