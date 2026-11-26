import { PendingLayout } from "@/components/ui/PendingLayout";
import { Suspense } from "react";
import { AnswerBlockPending } from "@/features/chat/answer-ui/AnswerBlockPending";
import { lazyComponent } from "@/lib/react/lazyComponent";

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
