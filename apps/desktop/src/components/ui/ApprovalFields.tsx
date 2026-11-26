import {
  PREVIOUS_VALUE,
  PRESENTATION_BODY,
  type ApprovalPresentation
} from "@arden-hq/protocol/chat";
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
    body.kind === PRESENTATION_BODY.body &&
    (body.before.kind === PREVIOUS_VALUE.none || body.before.text === body.text ? (
      <InlineMarkup text={body.text} />
    ) : (
      <ProseTextDiff before={body.before.text} after={body.text} />
    ));
  return (
    <>
      {fields.length > 0 && (
        <FactList>
          {fields.map((field, index) => (
            <Fact key={`${field.label}:${index}`} label={field.label}>
              {field.from.kind === PREVIOUS_VALUE.none || field.from.text === field.value ? (
                field.value
              ) : (
                <>
                  {wordDiffMarks(field.from.text, "", "removed")}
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
      {body.kind === PRESENTATION_BODY.body && (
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
