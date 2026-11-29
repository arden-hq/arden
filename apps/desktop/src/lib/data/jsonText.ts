import { Schema } from "effect";

export const decodeJsonText: (text: string) => unknown = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown)
);
