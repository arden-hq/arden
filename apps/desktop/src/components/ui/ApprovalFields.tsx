import type { ApprovalPresentation } from "@arden-hq/protocol/chat";
import { EdgeScroll } from "@/components/ui/EdgeScroll";
import { Fact, FactList } from "@/components/ui/FactList";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { ProseTextDiff } from "@/components/ui/ProseHunkDiff";
import { wordDiffMarks } from "@/components/ui/wordDiffMarks";
import { Stack } from "@/components/layout/Layout";

export function ApprovalFields({
  fields,
  body,
  scrollBody = true
}: {
  fields: ApprovalPresentation["fields"];
  body: ApprovalPresentation["body"];
  scrollBody?: boolean;
}): React.JSX.Element {
  const bodyContent =
    body &&
    (body.before === undefined || body.before === body.text ? (
      <InlineMarkup text={body.text} />
    ) : (
      <ProseTextDiff before={body.before} after={body.text} />
    ));
  return (
    <>
      {fields.length > 0 && (
        <FactList>
          {fields.map((field, index) => (
            <Fact key={`${field.label}:${index}`} label={field.label}>
              {field.from === undefined || field.from === field.value ? (
                field.value
              ) : (
                <>
                  {wordDiffMarks(field.from, "", "removed")}
                  <span aria-hidden className="px-1.5 text-muted">
                    →
                  </span>
                  {wordDiffMarks(field.value, "", "added")}
                </>
              )}
            </Fact>
          ))}
        </FactList>
      )}
      {body && (
        <Stack gap="xs">
          <div className="text-xs font-medium text-muted">{body.label}</div>
          {scrollBody ? (
            <EdgeScroll
              className="approval-fields__body approval-document__payload whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed text-ink"
              tabIndex={0}
            >
              {bodyContent}
            </EdgeScroll>
          ) : (
            <div className="whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-relaxed text-ink">
              {bodyContent}
            </div>
          )}
        </Stack>
      )}
    </>
  );
}
