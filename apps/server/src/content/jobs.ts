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

export const MATCH_BUDGET_MS = 1_000

export interface MatchRequest {
  readonly text: string
  readonly pattern: string
  readonly ignoreCase: boolean
  readonly offset: number
  readonly limit: number
}

export type TextMatches =
  | {
      readonly kind: "found"
      readonly count: number
      readonly hits: ReadonlyArray<{ readonly line: number; readonly position: number }>
      readonly previous: number
    }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "stopped"; readonly message: string }

export const textLines = (text: string): Array<string> => {
  const lines = text.split(/\r?\n/u)
  if (lines.at(-1) === "") lines.pop()
  return lines
}

export interface ContentJobs {
  readonly match: { readonly input: MatchRequest; readonly output: TextMatches }
  readonly html: { readonly input: HtmlRequest; readonly output: HtmlContent }
  readonly pdf: { readonly input: Uint8Array; readonly output: PdfText }
  readonly png: { readonly input: PngRequest; readonly output: FittedImage | undefined }
}
