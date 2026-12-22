import type { MailRequest } from "./jobs.js"

const LINE = /.{1,76}/gu

export const encodeMail = ({ parts, maxBytes }: MailRequest): string | undefined => {
  const text = parts.map((part) => (typeof part === "string" ? part : wrappedBase64(part))).join("")
  const bytes = Buffer.from(text, "utf8")
  return bytes.byteLength > maxBytes ? undefined : bytes.toString("base64url")
}

const wrappedBase64 = (bytes: Uint8Array): string =>
  (
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64").match(LINE) ??
    []
  ).join("\r\n")
