import { countOf } from "@arden-hq/std/count"
import type { ImageInputLimits } from "@arden-hq/loop"
import path from "node:path"

import { fitPng, PDF_TEXT, type PdfText } from "../content/content.js"
import { fitImageWithSips } from "../lib/image-fit-sips.js"
import { fitsLimits, imageSize, patchCount, type ImageSize } from "../lib/prompt-image.js"

const FORMAT_NAMES = {
  png: "PNG",
  jpeg: "JPEG",
  gif: "GIF",
  webp: "WebP",
  heic: "HEIC"
} as const
export type ImageFormat = keyof typeof FORMAT_NAMES

export const FILE_KIND = { text: "text", pdf: "pdf", image: "image", binary: "binary" } as const
export type FileKind =
  | { readonly kind: typeof FILE_KIND.text }
  | { readonly kind: typeof FILE_KIND.pdf }
  | { readonly kind: typeof FILE_KIND.image; readonly format: ImageFormat }
  | { readonly kind: typeof FILE_KIND.binary; readonly label: string }

const GIT_BINARY_SNIFF_BYTES = 8_000
const HEIF_BRANDS: ReadonlySet<string> = new Set(["heic", "heix", "heim", "heis", "mif1", "msf1"])
const BINARY_LABELS: Readonly<Record<string, string>> = {
  ".doc": "a Word document",
  ".docx": "a Word document",
  ".xls": "an Excel spreadsheet",
  ".xlsx": "an Excel spreadsheet",
  ".ppt": "a PowerPoint presentation",
  ".pptx": "a PowerPoint presentation",
  ".zip": "a ZIP archive"
}

const startsWith = (bytes: Uint8Array, sig: ReadonlyArray<number>): boolean =>
  sig.every((byte, index) => bytes[index] === byte)

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, to))

const imageFormat = (bytes: Uint8Array): ImageFormat | undefined => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png"
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "jpeg"
  if (ascii(bytes, 0, 4) === "GIF8") return "gif"
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "webp"
  if (ascii(bytes, 4, 8) === "ftyp" && HEIF_BRANDS.has(ascii(bytes, 8, 12))) return "heic"
  return undefined
}

const binaryLabel = (bytes: Uint8Array, name: string): string => {
  const ext = path.extname(name).toLowerCase()
  if (BINARY_LABELS[ext] !== undefined) return BINARY_LABELS[ext]
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) return "a ZIP archive"
  return ext.length > 1 ? `a binary ${ext} file` : "a binary file"
}

export const fileKind = (input: {
  readonly bytes: Uint8Array
  readonly name: string
}): FileKind => {
  const { bytes } = input
  if (ascii(bytes, 0, 5) === "%PDF-") return { kind: FILE_KIND.pdf }
  const format = imageFormat(bytes)
  if (format !== undefined) return { kind: "image", format }
  if (bytes.subarray(0, GIT_BINARY_SNIFF_BYTES).includes(0)) {
    return { kind: "binary", label: binaryLabel(bytes, input.name) }
  }
  return { kind: "text" }
}

export const binaryRefusal = (name: string, label: string): string =>
  `${name} is ${label}. Convert it to text before reading it with arden.files.read.`

export const pdfRefusal = (
  name: string,
  outcome: Exclude<PdfText, { readonly kind: "text" }>,
  canRenderPages: boolean
): string => {
  if (outcome.kind === PDF_TEXT.locked) {
    return `${name} is a password-protected PDF, so arden.files.read cannot read its text.`
  }
  if (outcome.kind === PDF_TEXT.unreadable) {
    return `${name} starts like a PDF but could not be parsed, so arden.files.read cannot read its text.`
  }
  return [
    `${name} is a PDF of ${countOf(outcome.pages, "page")} with no text layer (it is probably scanned), so it has no text to read.`,
    ...(canRenderPages
      ? [
          "To see it, render its pages to PNG files with arden.shell.run and read those images with arden.files.read."
        ]
      : [])
  ].join(" ")
}

export interface ModelImage {
  readonly mediaType: "image/png" | "image/jpeg"
  readonly data: Buffer
  readonly source: ImageSize
  readonly size: ImageSize
}

export const imageRefusal = (name: string, format: ImageFormat): string =>
  `${name} is a ${FORMAT_NAMES[format]} image, and the model on this chat cannot receive images, so arden.files.read cannot show it.`

export const imageConversionRefusal = (name: string, format: ImageFormat): string =>
  `${name} is a ${FORMAT_NAMES[format]} image that could not be converted for the model here.`

export const imageForModel = async (input: {
  readonly file: string
  readonly bytes: Uint8Array
  readonly format: ImageFormat
  readonly limits: ImageInputLimits | undefined
  readonly signal: AbortSignal
}): Promise<ModelImage | undefined> => {
  const { limits } = input
  const direct = async (): Promise<ModelImage | undefined> => {
    if (input.format === "png") {
      if (limits !== undefined) return fitPng({ bytes: input.bytes, limits }, input.signal)
      const size = imageSize(input.bytes, "image/png")
      return size === undefined
        ? undefined
        : { mediaType: "image/png", data: Buffer.from(input.bytes), source: size, size }
    }
    if (input.format !== "jpeg") return undefined
    const size = imageSize(input.bytes, "image/jpeg")
    const ok =
      size !== undefined &&
      (limits === undefined ||
        fitsLimits(
          size,
          { maxSide: limits.fitSide, maxPatches: limits.fitPatches },
          limits.patchSize
        ))
    return ok
      ? { mediaType: "image/jpeg", data: Buffer.from(input.bytes), source: size, size }
      : undefined
  }
  const image =
    (await direct()) ??
    (await fitImageWithSips({
      source: { kind: "file", file: input.file },
      format: input.format,
      limits,
      signal: input.signal
    }).catch((cause: unknown) => {
      if (input.signal.aborted) throw cause
      return undefined
    }))
  return image !== undefined &&
    (limits === undefined || patchCount(image.size, limits.patchSize) <= limits.maxPatches)
    ? image
    : undefined
}

export const imageNote = (name: string, format: ImageFormat, image: ModelImage): string => {
  const { source, size } = image
  const shown =
    source.width === size.width && source.height === size.height
      ? ""
      : `, shown at ${size.width}x${size.height}`
  return `${name} is a ${source.width}x${source.height} ${FORMAT_NAMES[format]} image${shown}. It is attached below.`
}
