import { ArrowDown02 } from "@/components/icons";
import { getState } from "@/stores";
import { ICON } from "@/lib/theme/icons";
import { landOnChatElement } from "@/lib/navigation/chatLanding";
import { reduceMotion } from "@/lib/motion/reduceMotion";

const CALLED_MS = 700;

function callApprovalCard(toolId: string): void {
  const state = getState();
  const approval = state.pendingApprovals.find((pending) => pending.toolId === toolId);
  if (approval?.runId === undefined) return;
  state.focusApproval({ runId: approval.runId, toolId });
  requestAnimationFrame(() => {
    const card = document.querySelector<HTMLElement>(
      `[data-approval-tool-id="${CSS.escape(toolId)}"]`
    );
    if (card === null) return;
    if (landOnChatElement(card) === undefined)
      card.scrollIntoView({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
    card.classList.add("is-called");
    window.setTimeout(() => card.classList.remove("is-called"), CALLED_MS);
  });
}

export function ReviewJump({ toolId }: { toolId: string }) {
  return (
    <button
      type="button"
      className="board-trace-row__need"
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
