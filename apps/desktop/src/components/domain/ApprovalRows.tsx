import { after, afterFrames } from "@/lib/dom/schedule";
import { ArrowDown02 } from "@/components/icons";
import { getState } from "@/stores";
import { ICON } from "@/lib/theme/icons";
import { landOnChatElement } from "@/lib/navigation/chatLanding";
import { reduceMotion } from "@/lib/motion/reduceMotion";

const CALLED_MS = 700;

function callApprovalCard(toolId: string): void {
  const state = getState();
  const approval = state.pendingApprovals.find((pending) => pending.toolId === toolId);
  if (approval?.runId == null) return;
  state.focusApproval({ runId: approval.runId, toolId });
  afterFrames(1, () => {
    const card = document.querySelector<HTMLElement>(
      `[data-approval-tool-id="${CSS.escape(toolId)}"]`
    );
    if (card === null) return;
    if (landOnChatElement(card) === undefined)
      card.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
    card.classList.add("is-called");
    after(CALLED_MS, () => card.classList.remove("is-called"));
  });
}

export function ReviewJump({ toolId }: { toolId: string }): React.JSX.Element {
  return (
    <button
      type="button"
      className="inline-flex flex-none items-center gap-1 p-0 [font:var(--type-meta)] font-medium tabular-nums text-warn whitespace-nowrap hover:underline hover:underline-offset-[3px]"
      title="Go to the card"
      onClick={(event) => {
        event.stopPropagation();
        callApprovalCard(toolId);
      }}
    >
      View approval
      <ArrowDown02 size={ICON.XS} aria-hidden />
    </button>
  );
}
