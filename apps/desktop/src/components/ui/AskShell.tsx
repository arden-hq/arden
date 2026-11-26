import type { ReactElement, ReactNode } from "react";
import { BlurSwap } from "@/components/ui/BlurSwap";
import { CardContent, CardHead } from "@/components/ui/CardParts";
import { InlineMarkup } from "@/components/ui/InlineMarkup";
import { inlineLabel } from "@/lib/markdown/inlineMarkup";
import "@/components/ui/ask.css";

export interface AskHead {
  readonly source: ReactNode;
  readonly when: ReactNode;
  readonly trail?: ReactNode;
}

export function AskShell({
  state,
  reading,
  head,
  heading,
  children,
  footer,
  status,
  questionId,
  record
}: {
  state: "open" | "resolved";
  reading: string;
  head: AskHead | null;
  heading: string;
  children?: ReactNode;
  footer?: ReactNode;
  status: ReactNode;
  questionId: string;
  record?: string | undefined;
}): React.JSX.Element {
  return (
    <section
      className="ask-block"
      data-state={state}
      data-question-id={questionId}
      data-continuity-record={record}
    >
      <BlurSwap variant="block" swapKey={reading} className="ask-block__layout" column>
        <CardHead
          source={head?.source}
          when={head?.when}
          trail={head?.trail}
          title={
            <h2 className="ask-block__heading" title={inlineLabel(heading)}>
              <InlineMarkup text={heading} />
            </h2>
          }
        />
        <CardContent kind="ask" actions={footer}>
          {children}
          {status && <AskPart kind="status">{status}</AskPart>}
        </CardContent>
      </BlurSwap>
    </section>
  );
}

export function AskStack({ children }: { children: ReactNode }): React.JSX.Element {
  return <div className="ask-stack">{children}</div>;
}

export function AskPart({
  kind,
  children
}: {
  kind: "detail" | "answer" | "timer" | "choices" | "status";
  children: ReactNode;
}): ReactElement {
  return (
    <div data-ask-part={kind} data-column="">
      {children}
    </div>
  );
}
