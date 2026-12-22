import { extractText, getDocumentProxy } from "unpdf"
import type { PdfText } from "./jobs.js"

export const readPdfText = async (bytes: Uint8Array): Promise<PdfText> => {
  let document: Awaited<ReturnType<typeof getDocumentProxy>>
  try {
    document = await getDocumentProxy(bytes, { verbosity: 0 })
  } catch (cause) {
    return cause instanceof Error && cause.name === "PasswordException"
      ? { kind: "locked" }
      : { kind: "unreadable" }
  }
  try {
    const { totalPages, text } = await extractText(document, { mergePages: false })
    if (text.every((page) => page.trim().length === 0)) {
      return { kind: "no_text", pages: totalPages }
    }
    return {
      kind: "text",
      pages: totalPages,
      text: text
        .map(
          (page, index) =>
            `[Page ${index + 1} of ${totalPages}]\n${page.trim() || "(This page has no text layer.)"}\n`
        )
        .join("\n")
    }
  } catch {
    return { kind: "unreadable" }
  } finally {
    await document.loadingTask.destroy()
  }
}
