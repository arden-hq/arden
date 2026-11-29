import { sha256Bytes } from "@arden-hq/std/hash"
import { slugify } from "@arden-hq/std/slug"

const ADJECTIVES = [
  "amber",
  "brave",
  "bright",
  "brisk",
  "calm",
  "clear",
  "clever",
  "cosmic",
  "crisp",
  "eager",
  "gentle",
  "golden",
  "happy",
  "kind",
  "lucid",
  "mellow",
  "nimble",
  "peaceful",
  "quiet",
  "radiant",
  "steady",
  "swift",
  "vivid",
  "wise"
] as const

const ANIMALS = [
  "badger",
  "beaver",
  "bison",
  "crane",
  "dolphin",
  "falcon",
  "finch",
  "fox",
  "gecko",
  "heron",
  "koala",
  "lark",
  "lynx",
  "otter",
  "owl",
  "panda",
  "pigeon",
  "puma",
  "raven",
  "seal",
  "sparrow",
  "tiger",
  "turtle",
  "wolf"
] as const

const digest = (value: string): Buffer => sha256Bytes(value)

export const REF_SUFFIX_LENGTHS = [6, 8, 10, 12] as const

const suffix = (value: Buffer, length = 6): string => {
  const space = 36n ** BigInt(length)
  return (value.readBigUInt64BE(0) % space).toString(36).padStart(length, "0")
}

const slug = (value: string): string =>
  slugify(value, { normalize: "nfkd-ascii", max: 56, trimCut: true, fallback: "item" })

export const namedPublicRef = (
  name: string,
  identity: string,
  length: (typeof REF_SUFFIX_LENGTHS)[number] = 6
): string => {
  const value = digest(`${name}\0${identity}`)
  return `${slug(name)}~${suffix(value, length)}`
}

export const publicRefSuffix = (
  identity: string,
  length: (typeof REF_SUFFIX_LENGTHS)[number] = 6
): string => suffix(digest(`suffix\0${identity}`), length)

export const friendlySessionRef = (identity: string): string => {
  const value = digest(`session\0${identity}`)
  const adjective = ADJECTIVES[value.readUInt16BE(8) % ADJECTIVES.length]
  const animal = ANIMALS[value.readUInt16BE(10) % ANIMALS.length]
  return `${adjective}-${animal}~${suffix(value)}`
}
