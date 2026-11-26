import type { UiMessageImage } from "@/stores";
import {
  splitAttachedFiles,
  withAttachedFiles as joinAttachedFiles
} from "@arden-hq/protocol/chat";
import type { AttachedFile } from "@/stores/composer-draft";
import { blobBase64 } from "@/lib/dom/blobBase64";

const isImageType = (type: string): type is UiMessageImage["mediaType"] =>
  type === "image/png" || type === "image/jpeg";

export function isInlineImage(file: Pick<File, "type">): boolean {
  return isImageType(file.type);
}

export function withAttachedFiles(text: string, files: ReadonlyArray<AttachedFile>): string {
  return joinAttachedFiles(
    text,
    files.map((file) => ({ path: file.path, directory: file.entry === "directory" }))
  );
}

export function draftOfMessage(
  content: string,
  images: ReadonlyArray<UiMessageImage> = []
): {
  text: string;
  files: ReadonlyArray<AttachedFile>;
  images: UiMessageImage[];
} {
  const { text, files } = splitAttachedFiles(content);
  return {
    text,
    files: files.map((file) => ({
      path: file.path,
      name: file.name,
      entry: file.directory ? "directory" : "file"
    })),
    images: images.map((image) => ({ mediaType: image.mediaType, data: image.data }))
  };
}

/** Images and files together on one message. Owner decision, 2026-11-11: 10,
 *  the cap another chat app uses; nothing in the engine sets one. */
export const MAX_ATTACHMENTS = 10;

/** Image limits, owner decision 2026-11-12, taken from other agents' code. One
 *  image: 20 MB, as OpenCode's picker and the engine's own image artifacts.
 *  All images on a message: 32 MB, as Codex, because they travel inline in one
 *  request. Pixel size needs no limit here: the engine shrinks images for the
 *  model. Files have none either: they are attached by path, not inline. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const MAX_MESSAGE_IMAGE_BYTES = 32 * 1024 * 1024;

const megabytes = (bytes: number): number => bytes / (1024 * 1024);

export interface AttachFailure {
  readonly name: string;
  readonly reason:
    | "no_path"
    | "unreadable"
    | "missing"
    | "permission"
    | "unsupported"
    | "failed"
    | "too_many"
    | "too_large"
    | "too_much";
}

const FAILURE_CLAUSE: Record<AttachFailure["reason"], string> = {
  no_path: "only PNG and JPEG images can be pasted",
  unreadable: "Arden couldn’t read it",
  missing: "it no longer exists",
  permission: "macOS blocked access to it",
  unsupported: "it isn’t a file or a folder",
  failed: "Arden couldn’t copy it",
  too_many: `a message holds at most ${MAX_ATTACHMENTS} attachments`,
  too_large: `an image can be at most ${megabytes(MAX_IMAGE_BYTES)} MB`,
  too_much: `the images on a message can total at most ${megabytes(MAX_MESSAGE_IMAGE_BYTES)} MB`
};

export function attachFailureLine(failures: ReadonlyArray<AttachFailure>): string | undefined {
  const [first] = failures;
  if (first === undefined) return undefined;
  const name = first.name || "a file";
  const clause = FAILURE_CLAUSE[first.reason];
  if (failures.length === 1) return `Couldn’t attach ${name} because ${clause}.`;
  if (failures.every((failure) => failure.reason === first.reason))
    return `Couldn’t attach ${failures.length} files, starting with ${name}, because ${clause}.`;
  const others = failures.length - 1;
  return `Couldn’t attach ${name} because ${clause}; ${others} other ${others === 1 ? "file" : "files"} didn’t attach either.`;
}

export async function fileToImageBlock(file: File): Promise<UiMessageImage> {
  const mediaType = file.type;
  if (!isImageType(mediaType)) throw new Error("Only PNG and JPEG images are supported");
  const data = await blobBase64(file);
  if (data.length === 0) throw new Error("Image is empty");
  return { mediaType, data };
}

export const MENTION_TRIGGER = { command: "/", entity: "@" } as const;

export function mentionQueryAt(
  text: string,
  caret: number
): {
  query: string;
  start: number;
  trigger: (typeof MENTION_TRIGGER)[keyof typeof MENTION_TRIGGER];
} | null {
  const head = text.slice(0, caret);
  const at = Math.max(head.lastIndexOf("/"), head.lastIndexOf("@"));
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(head.charAt(at - 1))) return null;
  const token = head.slice(at + 1);
  if (/\s/.test(token)) return null;
  return { query: token, start: at, trigger: head[at] as "/" | "@" };
}
