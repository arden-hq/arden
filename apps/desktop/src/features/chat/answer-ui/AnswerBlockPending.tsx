import { Skeleton } from "@/components/ui/Skeleton";
import { BlockHeader } from "@/features/chat/answer-ui/blockHeader";

export function AnswerBlockPending(): React.JSX.Element {
  return (
    <BlockHeader
      title={<Skeleton width="40%" height="1lh" />}
      subtitle={<Skeleton width="60%" height="1lh" />}
    />
  );
}
