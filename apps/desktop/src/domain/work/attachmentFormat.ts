import type { SpaceTaskAttachment } from "@arden-hq/protocol/spaces/work";

const ATTACHMENT_MEDIA_TYPE = {
  textMarkdown: "text/markdown",
  textXMarkdown: "text/x-markdown",
  textPlain: "text/plain",
  applicationOctetStream: "application/octet-stream"
} as const;

type AttachmentMediaType = (typeof ATTACHMENT_MEDIA_TYPE)[keyof typeof ATTACHMENT_MEDIA_TYPE];

export type AttachmentTextFormat = "markdown" | "text";

function attachmentMediaType(mediaType: string): AttachmentMediaType | undefined {
  const bare = mediaType.split(";", 1)[0]?.trim().toLowerCase();
  return Object.values(ATTACHMENT_MEDIA_TYPE).find((known) => known === bare);
}

export function attachmentTextFormat(
  attachment: Pick<SpaceTaskAttachment, "media_type" | "name">
): AttachmentTextFormat | undefined {
  const mediaType = attachmentMediaType(attachment.media_type);
  if (
    mediaType === ATTACHMENT_MEDIA_TYPE.textMarkdown ||
    mediaType === ATTACHMENT_MEDIA_TYPE.textXMarkdown
  )
    return "markdown";
  if (mediaType === undefined) return undefined;
  if (/\.(md|markdown)$/i.test(attachment.name)) return "markdown";
  if (mediaType === ATTACHMENT_MEDIA_TYPE.textPlain || /\.txt$/i.test(attachment.name))
    return "text";
  return undefined;
}
