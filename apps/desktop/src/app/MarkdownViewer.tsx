import { useViewStore } from "@/stores/view";
import { Stack } from "@/components/layout/Layout";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { Button } from "@/components/ui/Button";
import { Folder } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { revealLocalPath } from "@/actions/localFiles";
import { filePlace } from "@/lib/navigation/fileLocation";

export function MarkdownViewer(): React.JSX.Element {
  const view = useViewStore((s) => s.viewingMarkdown);
  const close = useViewStore((s) => s.setViewingMarkdown);

  return (
    <SystemSheet
      open={!!view}
      onClose={() => close(null)}
      title={view?.title ?? "Markdown viewer"}
      ariaLabel={view?.title ?? "Markdown viewer"}
      closeLabel="Close Markdown viewer"
      headerAction={
        <>
          {view?.kind === "file" && (
            <Button
              iconOnly
              onClick={() => void revealLocalPath(view.path)}
              aria-label="Show in Finder"
              title="Show in Finder"
            >
              <Folder size={ICON.SM} />
            </Button>
          )}
        </>
      }
    >
      {view && (
        <>
          <article className="mx-auto max-w-[var(--measure-document)]">
            <Stack gap="lg">
              {view.kind === "skill" && view.subtitle && (
                <p className="text-fixed-metadata leading-[calc(1/0.75)] font-mono text-muted">
                  {view.subtitle}
                </p>
              )}
              {view.kind === "file" && <FileWhere path={view.path} />}
              <MarkdownDocument content={view.content} />
            </Stack>
          </article>
        </>
      )}
    </SystemSheet>
  );
}

function FileWhere({ path }: { path: string }) {
  const where = `in ${filePlace(path).where}`;
  return (
    <p
      data-file-where
      className="min-w-0 truncate text-fixed-metadata leading-[calc(1/0.75)] text-muted"
      title={where}
    >
      {where}
    </p>
  );
}
