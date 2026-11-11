import { CHAT_MESSAGE_MAX_LENGTH } from "@arden-hq/protocol/chat";
import { attempt } from "@arden-hq/std/attempt";
import type { ClipboardEvent } from "react";
import { useStore, type UiMessageImage } from "@/stores";
import {
  selectPendingFiles,
  selectPendingImages,
  type AttachedFile
} from "@/stores/composer-draft";
import { filesBridge, localPathOf } from "@/lib/desktop/bridge";
import { clipboardMarkdown } from "@/lib/dom/clipboardMarkdown";
import {
  MAX_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_IMAGE_BYTES,
  attachFailureLine,
  fileToImageBlock,
  isInlineImage,
  withAttachedFiles,
  type AttachFailure
} from "@/features/chat/lib/composerHelpers";
import { pasteEditorText, serializeEditor } from "@/features/chat/lib/mentionEditor";

export interface ReadAttachments {
  readonly images: UiMessageImage[];
  readonly files: AttachedFile[];
  readonly failure: string | undefined;
}

/** A paste longer than this becomes a "Pasted text" file instead of composer
 *  text. Owner decision, 2026-11-11: 32k; the 16k another app uses was too low. */
const PASTE_AS_FILE_LENGTH = 32_000;

export function pasteIntoComposer(
  event: ClipboardEvent<HTMLElement>,
  pendingFiles: ReadonlyArray<AttachedFile>,
  attach: (source: File[] | { text: string }) => unknown
): void {
  event.preventDefault();
  const files = Array.from(event.clipboardData.files);
  if (files.length > 0) {
    void attach(files);
    return;
  }
  const text = clipboardMarkdown(event.clipboardData) ?? event.clipboardData.getData("text/plain");
  if (!text) return;
  const editor = event.currentTarget;
  const selection = editor.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
  const replaced =
    range && !range.collapsed && editor.contains(range.commonAncestorContainer)
      ? serializeEditor(range.cloneContents()).length
      : 0;
  const current = withAttachedFiles(serializeEditor(editor), pendingFiles);
  if (
    text.length > PASTE_AS_FILE_LENGTH ||
    current.length - replaced + text.length > CHAT_MESSAGE_MAX_LENGTH
  ) {
    void attach({ text });
    return;
  }
  pasteEditorText(editor, text);
}

function attachmentRoom(): number {
  const state = useStore.getState();
  const held = selectPendingImages(state).length + selectPendingFiles(state).length;
  return Math.max(0, MAX_ATTACHMENTS - held);
}

/** The images that fit the size limits; each one that does not is a failure. */
function admittedImages(offered: ReadonlyArray<File>, failures: AttachFailure[]): File[] {
  // Held images are base64: three bytes for every four characters.
  let total = selectPendingImages(useStore.getState()).reduce(
    (bytes, image) => bytes + image.data.length * 0.75,
    0
  );
  return offered.filter((file) => {
    const reason = sizeRefusal(file.size, total);
    if (reason === undefined) total += file.size;
    else failures.push({ name: file.name, reason });
    return reason === undefined;
  });
}

function sizeRefusal(size: number, held: number): "too_large" | "too_much" | undefined {
  if (size > MAX_IMAGE_BYTES) return "too_large";
  return held + size > MAX_MESSAGE_IMAGE_BYTES ? "too_much" : undefined;
}

export async function readAttachments(
  offered: ReadonlyArray<File | { text: string }>
): Promise<ReadAttachments> {
  const room = attachmentRoom();
  const files = offered.slice(0, room);
  const failures: AttachFailure[] = offered.slice(room).map((file) => ({
    name: file instanceof File ? file.name : "Pasted text",
    reason: "too_many"
  }));
  const imageFiles = admittedImages(
    files.filter((file): file is File => file instanceof File && isInlineImage(file)),
    failures
  );
  const imageResults = await Promise.allSettled(imageFiles.map(fileToImageBlock));
  const images = imageResults.flatMap((result, index) => {
    if (result.status === "fulfilled") return [result.value];
    failures.push({ name: imageFiles[index]?.name ?? "", reason: "unreadable" });
    return [];
  });
  const referenced = await Promise.all(
    files
      .filter((file) => !(file instanceof File && isInlineImage(file)))
      .map(async (file): Promise<AttachedFile | undefined> => {
        const name = file instanceof File ? file.name : "Pasted text";
        const source = file instanceof File ? localPathOf(file) : file;
        if (source === undefined) {
          failures.push({ name, reason: "no_path" });
          return undefined;
        }
        const result = await attempt(() => filesBridge().attach(source)).catch(() => ({
          kind: "error" as const,
          name,
          reason: "failed" as const
        }));
        if (result.kind === "attached")
          return { path: result.path, name: result.name, entry: result.entry };
        failures.push({ name: result.name || name, reason: result.reason });
        return undefined;
      })
  );
  return {
    images,
    files: referenced.filter((file) => file !== undefined),
    failure: attachFailureLine(failures)
  };
}
