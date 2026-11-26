import { QUEUED_STATUS, type QueuedMessage } from "@/stores/queue-types";
import { SPRING_DISCLOSURE } from "@/lib/motion/tokens";

export const QUEUE_MIRROR_MS = 2000;

export const QUEUE_ITEM_HEIGHT_PX = 44;
const QUEUE_COMPOSER_GAP_PX = 8;
export const QUEUE_STACK_PEEK_PX = 12;
export const QUEUE_STACK_SCALE_STEP = 0.05;
export const QUEUE_STACK_GAP_PX = 8;
export const QUEUE_STACK_MAX_PEEKS = 2;
export const QUEUE_SPRING = SPRING_DISCLOSURE;

export function isWaitingQueuedMessage(message: QueuedMessage): boolean {
  return message.status !== QUEUED_STATUS.sending;
}

export function queueStackExtentPx(total: number): number {
  if (total <= 0) return 0;
  return (
    QUEUE_ITEM_HEIGHT_PX +
    Math.min(total - 1, QUEUE_STACK_MAX_PEEKS) * QUEUE_STACK_PEEK_PX +
    QUEUE_COMPOSER_GAP_PX
  );
}
