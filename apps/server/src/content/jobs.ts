import type { ImageInputLimits } from "@arden-hq/loop"
import type { ImageSize } from "../lib/prompt-image.js"

export const WEB_FORMAT = { markdown: "markdown", text: "text", html: "html" } as const

export interface HtmlRequest {
  readonly html: string
  readonly format: (typeof WEB_FORMAT)[keyof typeof WEB_FORMAT]
  readonly base?: string
}

export interface HtmlContent {
  readonly content: string
  readonly title: string | undefined
}

export const PDF_TEXT = {
  text: "text",
  noText: "no_text",
  locked: "locked",
  unreadable: "unreadable"
} as const

export type PdfText =
  | { readonly kind: typeof PDF_TEXT.text; readonly text: string; readonly pages: number }
  | { readonly kind: typeof PDF_TEXT.noText; readonly pages: number }
  | { readonly kind: typeof PDF_TEXT.locked }
  | { readonly kind: typeof PDF_TEXT.unreadable }

export interface PngRequest {
  readonly bytes: Uint8Array
  readonly limits: Pick<ImageInputLimits, "patchSize" | "fitSide" | "fitPatches">
}

export interface FittedImage {
  readonly mediaType: "image/png"
  readonly data: Uint8Array
  readonly source: ImageSize
  readonly size: ImageSize
}

export interface ContentJobs {
  readonly html: { readonly input: HtmlRequest; readonly output: HtmlContent }
  readonly pdf: { readonly input: Uint8Array; readonly output: PdfText }
  readonly png: { readonly input: PngRequest; readonly output: FittedImage | undefined }
}
