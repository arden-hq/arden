import { DiffReview } from "@/components/ui/DiffReview";
import { InlineError } from "@/components/ui/InlineError";

export function PatchDiff({
  path,
  patch,
  truncated,
  fileHeader = false
}: {
  path: string;
  patch: string;
  truncated: boolean;
  fileHeader?: boolean;
}) {
  const file = { path, content: "" };
  return (
    <>
      {truncated && <InlineError tone="muted">Some later changes aren’t shown.</InlineError>}
      <div className="work-change-diff">
        <DiffReview
          before={file}
          after={file}
          rawPatch={patch}
          modes={["raw"]}
          initialMode="raw"
          hideFooter
          bare
          fileHeader={fileHeader}
        />
      </div>
    </>
  );
}
