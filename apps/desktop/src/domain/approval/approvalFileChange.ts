import { countOf } from "@arden-hq/std/count";
import { parseUnifiedPatch, patchChangedLines } from "@/components/ui/diffReviewTypes";
import { splitFilePath } from "@/lib/navigation/fileLocation";
import { toolDisplay } from "@/domain/tool-display";
import { TOOL_DISPLAY_CARD } from "@/lib/protocolValues/tools";

const FILE_CHANGE_VERB = { create: "Create", replace: "Replace", edit: "Edit" } as const;

type FileChangeVerb = (typeof FILE_CHANGE_VERB)[keyof typeof FILE_CHANGE_VERB];

interface FileChange {
  readonly verb: FileChangeVerb;
  readonly name: string;
  readonly directory: string;
  readonly meta: string;
}

export const FILE_CHANGE_APPROVAL_KIND = {
  created: "created",
  changed: "changed"
} as const;

export type FileChangeApproval =
  | (FileChange & {
      readonly kind: typeof FILE_CHANGE_APPROVAL_KIND.created;
      readonly content: string;
    })
  | (FileChange & {
      readonly kind: typeof FILE_CHANGE_APPROVAL_KIND.changed;
      readonly patch: string;
    });

const PREVIEW = /^(Create|Replace|Edit) (\S.*)$/;

function fileChangeVerb(word: string | undefined): FileChangeVerb | undefined {
  return Object.values(FILE_CHANGE_VERB).find((verb) => verb === word);
}

export function readFileChangeApproval(
  toolName: string,
  preview: string | undefined,
  diff: string | undefined
): FileChangeApproval | null {
  if (toolDisplay(toolName).card !== TOOL_DISPLAY_CARD.fileChange || diff === undefined)
    return null;
  const match = PREVIEW.exec(preview?.trim() ?? "");
  const verb = fileChangeVerb(match?.[1]);
  const displayPath = match?.[2];
  if (verb === undefined || displayPath === undefined) return null;
  const file = { verb, ...splitFilePath(displayPath) };
  if (verb === FILE_CHANGE_VERB.create) {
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
