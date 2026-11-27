export {
  bytesToHex as toHex,
  concatBytes as concat,
  hexToBytes as fromHex,
  utf8ToBytes as utf8
} from "@noble/hashes/utils.js"

declare const TextDecoder: new (
  label: string,
  options: { fatal: boolean }
) => { decode(input: Uint8Array): string }

const decoder = new TextDecoder("utf-8", { fatal: true })

export const fromUtf8 = (bytes: Uint8Array): string => decoder.decode(bytes)

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0)
  return diff === 0
}

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const lookup = new Map(Array.from(alphabet, (char, index) => [char, index]))

/** RFC 4648 §5 base64url without padding — the only base64 on the wire. */
export const toB64url = (bytes: Uint8Array): string => {
  let out = ""
  for (let i = 0; i < bytes.length; i += 3) {
    const chunk = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    const chars = Math.min(bytes.length - i, 3) + 1
    for (let j = 0; j < chars; j++) out += alphabet[(chunk >> (18 - j * 6)) & 63]
  }
  return out
}

export const fromB64url = (text: string): Uint8Array => {
  if (text.length % 4 === 1) throw new Error("invalid base64url")
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let bits = 0
  let value = 0
  let index = 0
  for (const char of text) {
    const digit = lookup.get(char)
    if (digit === undefined) throw new Error("invalid base64url")
    value = (value << 6) | digit
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[index++] = (value >> bits) & 0xff
    }
  }
  if ((value & ((1 << bits) - 1)) !== 0) throw new Error("invalid base64url")
  return out
}
