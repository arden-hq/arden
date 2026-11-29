import {
  APPROVAL_CARD_DETAIL,
  APPROVAL_FILE_CHANGE_MODE,
  type ApprovalCardDetail
} from "@arden-hq/protocol/chat";
import { CodeWell } from "@/components/ui/CodeWell";
import { ProseHunkDiff } from "@/components/ui/ProseHunkDiff";
import { StreamingCode } from "@/components/ui/StreamingCode";
import { useCodeHighlighter } from "@/hooks/useCodeHighlighter";
import { Stack } from "@/components/layout/Layout";

type FileChangeDetail = Extract<
  ApprovalCardDetail,
  { readonly kind: typeof APPROVAL_CARD_DETAIL.fileChange }
>;

export function ApprovalFileChangeDetails({
  change,
  diff
}: {
  change: FileChangeDetail;
  diff: string;
}): React.JSX.Element {
  return (
    <div className="grid gap-2.5" data-approval-file-change>
      {(change.directory || change.meta) && (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-fixed-metadata leading-[calc(1/0.75)] text-muted">
          {change.directory && <span className="font-mono text-ink-soft">{change.directory}</span>}
          {change.meta && <span>{change.meta}</span>}
        </div>
      )}
      {change.mode === APPROVAL_FILE_CHANGE_MODE.created ? (
        <NewFile name={change.name} content={change.content} />
      ) : (
        <ProseHunkDiff patch={diff} maxRows={Number.POSITIVE_INFINITY} />
      )}
    </div>
  );
}

function NewFile({ name, content }: { name: string; content: string }) {
  const highlight = useCodeHighlighter();
  const dot = name.lastIndexOf(".");
  const language = dot === -1 ? "" : name.slice(dot + 1).toLocaleLowerCase();
  return (
    <Stack gap="xs">
      <CodeWell tone="ink" className="leading-[var(--leading-body)]">
        <StreamingCode
          className={language === "" ? "" : `language-${language}`}
          code={content}
          highlight={highlight}
          language={language}
        />
      </CodeWell>
    </Stack>
  );
}
