import type { SessionExportResponse } from "@arden-hq/protocol/sessions";

export function downloadSessionExport(exported: SessionExportResponse): void {
  downloadText({
    content: exported.content,
    filename: exported.filename,
    mediaType: exported.media_type
  });
}

export function downloadText({
  content,
  filename,
  mediaType
}: {
  readonly content: string;
  readonly filename: string;
  readonly mediaType: string;
}): void {
  downloadBlob(new Blob([content], { type: mediaType }), filename);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
