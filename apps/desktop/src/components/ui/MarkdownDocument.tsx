import { useMemo, type ComponentProps } from "react";
import { Markdown } from "@/components/ui/Markdown";
import { ReadingDocument } from "@/components/layout/ReadingDocument";
import { Properties } from "@/components/ui/Properties";
import { parseMarkdownFile } from "@/lib/markdown/frontmatter";
import { codeDocument } from "@/lib/markdown/markdownFence";

export function MarkdownDocument({
  content,
  ...props
}: ComponentProps<typeof Markdown>): React.JSX.Element {
  const file = useMemo(() => parseMarkdownFile(content), [content]);
  if (file.kind === "invalid")
    return (
      <Markdown
        {...props}
        content={`${codeDocument(`---\n${file.yaml}\n---`, "yaml")}\n\n${file.body}`}
      />
    );
  return (
    <ReadingDocument
      properties={
        file.kind === "properties" && (
          <Properties frontmatter={file.properties} editable={false} defaultOpen />
        )
      }
    >
      <Markdown {...props} content={file.body} />
    </ReadingDocument>
  );
}
