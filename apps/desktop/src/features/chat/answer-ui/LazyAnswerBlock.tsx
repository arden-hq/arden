import { Suspense } from "react";
import { PendingLayout } from "@/components/ui/PendingLayout";
import { lazyComponent } from "@/lib/react/lazyComponent";
import { AnswerBlockPending } from "./answerParts";

const AnswerBlock = lazyComponent(() =>
  import("@/features/chat/answer-ui/AnswerBlock").then((module) => module.default)
);

export function LazyAnswerBlock({
  body,
  closed
}: {
  readonly body: string;
  readonly closed: boolean;
}): React.JSX.Element {
  return (
    <Suspense
      fallback={
        closed ? (
          <PendingLayout />
        ) : (
          <div className="au-host au-block">
            <AnswerBlockPending />
          </div>
        )
      }
    >
      <AnswerBlock body={body} closed={closed} />
    </Suspense>
  );
}
