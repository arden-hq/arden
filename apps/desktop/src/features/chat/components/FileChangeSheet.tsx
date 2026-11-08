import type { ActivityItem } from "@/stores";
import { SystemSheet } from "@/components/ui/SystemSheet";
import { PathTitle } from "@/features/chat/components/PathTitle";
import { PatchDiff } from "@/features/chat/components/PatchDiff";

export function FileChangeSheet({
  change,
  onClose
}: {
  change: NonNullable<ActivityItem["appliedFileEdit"]>;
  onClose: () => void;
}) {
  return (
    <SystemSheet
      open
      onClose={onClose}
      title={<PathTitle path={change.path} />}
      ariaLabel={`Review applied changes to ${change.path}`}
      status={<LineStat add={change.additions} del={change.deletions} />}
      closeLabel="Close file changes"
      body="review"
      dismissTransientsOnOpen={false}
    >
      <div data-bleed="">
        <PatchDiff path={change.path} patch={change.patch} truncated={change.truncated} />
      </div>
    </SystemSheet>
  );
}

export function LineStat({ add, del }: { add: number; del: number }) {
  return (
    <span className="chat-changes__totals">
      {add > 0 && <span data-add>{`+${add.toLocaleString()}`}</span>}
      {del > 0 && <span data-del>{`−${del.toLocaleString()}`}</span>}
    </span>
  );
}
