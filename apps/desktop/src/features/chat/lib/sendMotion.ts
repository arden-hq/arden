import { animate } from "motion/react";
import { reduceMotion } from "@/lib/motion/reduceMotion";
import { BLUR, DISTANCE, EASE_OUT, MOTION, SPRING_LAYOUT } from "@/lib/motion/tokens";

interface Departure {
  readonly messageId: string;
  readonly composer: HTMLElement;
}

let departure: Departure | undefined;

const GHOST_DROPPED_ATTRIBUTES = ["id", "contenteditable", "data-empty", "data-completion"];

function releaseText(input: HTMLElement): void {
  const parent = input.parentElement;
  if (!parent) return;
  const from = input.getBoundingClientRect();
  const ghost = input.cloneNode(true) as HTMLElement;
  for (const name of GHOST_DROPPED_ATTRIBUTES) ghost.removeAttribute(name);
  ghost.removeAttribute("role");
  ghost.setAttribute("aria-hidden", "true");
  Object.assign(ghost.style, {
    position: "absolute",
    margin: "0",
    width: `${from.width}px`,
    pointerEvents: "none"
  });
  parent.append(ghost);
  const host = (ghost.offsetParent ?? parent).getBoundingClientRect();
  ghost.style.left = `${from.left - host.left}px`;
  ghost.style.top = `${from.top - host.top}px`;
  void animate(
    ghost,
    { opacity: [1, 0], y: [0, -DISTANCE.contentSwap] },
    { duration: MOTION.snap, ease: EASE_OUT }
  ).then(() => ghost.remove());
  input.dataset.sent = "";
  const settle = () => {
    delete input.dataset.sent;
    input.removeEventListener("animationend", settle);
    input.removeEventListener("input", settle);
  };
  input.addEventListener("animationend", settle);
  input.addEventListener("input", settle);
}

export function departComposer(input: HTMLElement | null, messageId: string | undefined): void {
  departure = undefined;
  if (!input || reduceMotion()) return;
  const composer = input.closest<HTMLElement>(".board-composer");
  if (!composer) return;
  releaseText(input);
  if (messageId !== undefined) departure = { messageId, composer };
}

export function isArrivingFromComposer(messageId: string): boolean {
  return departure?.messageId === messageId;
}

export function arriveFromComposer(row: HTMLElement, messageId: string): void {
  const composer = departure?.messageId === messageId ? departure.composer : undefined;
  departure = undefined;
  const fade = animate(
    row,
    { opacity: [0, 1], filter: [`blur(${BLUR.subtle}px)`, "blur(0px)"] },
    { duration: MOTION.base, ease: EASE_OUT }
  );
  void fade.then(() => row.style.removeProperty("filter"));
  if (!composer?.isConnected) return;
  const lift = composer.getBoundingClientRect().top - row.getBoundingClientRect().top;
  if (lift <= 0) return;
  void animate(row, { y: [lift, 0], scale: [0.96, 1] }, SPRING_LAYOUT).then(() =>
    row.style.removeProperty("transform")
  );
}
