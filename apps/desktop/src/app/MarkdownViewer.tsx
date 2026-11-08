import { useViewStore } from "@/stores/view";
import { Stack } from "@/components/layout/Layout";
import { MarkdownDocument } from "@/components/ui/MarkdownDocument";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { Button } from "@/components/ui/Button";
import { Download, Folder } from "@/components/icons";
import { ICON } from "@/lib/theme/icons";
import { revealLocalPath } from "@/actions/localFiles";
import { filePlace } from "@/lib/navigation/fileLocation";
import { downloadBlob } from "@/lib/dom/sessionExport";

export function MarkdownViewer() {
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
          {view?.path !== undefined && (
            <Button
              iconOnly
              onClick={() => view.path !== undefined && void revealLocalPath(view.path)}
              aria-label="Show in Finder"
              title="Show in Finder"
            >
              <Folder size={ICON.SM} />
            </Button>
          )}
          {view?.download && (
            <Button
              iconOnly
              onClick={() =>
                view.download && downloadBlob(view.download.blob, view.download.filename)
              }
              aria-label={`Download ${view.download.filename}`}
              title="Download"
            >
              <Download size={ICON.SM} />
            </Button>
          )}
        </>
      }
    >
      {view && (
        <>
          <article className="mx-auto max-w-[46rem]">
            <Stack gap="lg">
              {view.subtitle && <p className="text-xs font-mono text-muted">{view.subtitle}</p>}
              {view.path !== undefined && <FileWhere path={view.path} />}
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
    <p data-file-where className="min-w-0 truncate text-xs text-muted" title={where}>
      {where}
    </p>
  );
}
