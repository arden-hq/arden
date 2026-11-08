import type { SpaceTaskAttachment } from "@arden-hq/protocol/spaces/work";

export type AttachmentTextFormat = "markdown" | "text";

export function attachmentTextFormat(
  attachment: Pick<SpaceTaskAttachment, "media_type" | "name">
): AttachmentTextFormat | undefined {
  const mediaType = attachment.media_type.split(";", 1)[0]?.trim().toLowerCase();
  if (mediaType === "text/markdown" || mediaType === "text/x-markdown") return "markdown";
  if (mediaType !== "text/plain" && mediaType !== "application/octet-stream") return undefined;
  if (/\.(md|markdown)$/i.test(attachment.name)) return "markdown";
  if (mediaType === "text/plain" || /\.txt$/i.test(attachment.name)) return "text";
  return undefined;
}
