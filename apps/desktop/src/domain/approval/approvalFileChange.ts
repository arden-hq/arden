import { countOf } from "@arden-hq/std/count";
import { parseUnifiedPatch, patchChangedLines } from "@/components/ui/diffReviewTypes";
import { splitFilePath } from "@/lib/navigation/fileLocation";
import { toolDisplay } from "@/domain/tool-display";

interface FileChange {
  readonly verb: string;
  readonly name: string;
  readonly directory: string;
  readonly meta: string;
}

export type FileChangeApproval =
  | (FileChange & { readonly kind: "created"; readonly content: string })
  | (FileChange & { readonly kind: "changed"; readonly patch: string });

const PREVIEW = /^(Create|Replace|Edit) (\S.*)$/;

export function readFileChangeApproval(
  toolName: string,
  preview: string | undefined,
  diff: string | undefined
): FileChangeApproval | null {
  if (toolDisplay(toolName).card !== "file_change" || diff === undefined) return null;
  const match = PREVIEW.exec(preview?.trim() ?? "");
  const verb = match?.[1];
  const displayPath = match?.[2];
  if (verb === undefined || displayPath === undefined) return null;
  const file = { verb, ...splitFilePath(displayPath) };
  if (verb === "Create") {
    const content = parseUnifiedPatch(diff)
      .map((hunk) => hunk.after)
      .join("\n");
    if (content === "") return null;
    const lines = content.split("\n").length;
    return {
      ...file,
      kind: "created",
      content,
      meta: `new file, ${countOf(lines, "line")}`
    };
  }
  const changed = patchChangedLines(diff);
  if (changed === 0) return null;
  return {
    ...file,
    kind: "changed",
    patch: diff,
    meta: `${changed} ${changed === 1 ? "line changes" : "lines change"}`
  };
}
