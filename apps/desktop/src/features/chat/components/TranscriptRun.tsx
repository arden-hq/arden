import { Message } from "@/features/chat/components/Message";
import { TurnGroup } from "@/features/chat/components/TurnGroup";
import { messageSegmentKey, type MessageSegment } from "@/domain/chat/messageSegments";
import type { SenderRun as SenderRunBlock } from "@/domain/chat/senderRuns";

export function TranscriptRun({
  run,
  segments
}: {
  run: SenderRunBlock;
  segments: readonly MessageSegment[];
  onManualResize: () => void;
}): (React.JSX.Element | null)[] {
  return run.indexes.map((at) => {
    const segment = segments[at];
    return segment ? <SegmentRows key={messageSegmentKey(segment)} segment={segment} /> : null;
  });
}

function SegmentRows({ segment }: { segment: MessageSegment }) {
  if (segment.turnId !== null) {
    return (
      <TurnGroup turnId={segment.turnId} userId={segment.userId} childIds={segment.childIds} />
    );
  }
  return (
    <div className="contents">
      {segment.childIds.map((id) => (
        <Message key={id} id={id} />
      ))}
    </div>
  );
}
