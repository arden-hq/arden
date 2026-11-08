import { CHAT_JUMP_WASH_MS } from "@/actions/messageJump";
import { cubicBezierCss, EASE_OUT, MOTION } from "@/lib/motion/tokens";
import { reduceMotion } from "@/lib/motion/reduceMotion";

/** The words a reply quotes, found again inside the rendered original.
 *  Text nodes are walked as one string so an excerpt that crosses a bold
 *  or a link still matches; the CSS Custom Highlight API paints it without
 *  touching the DOM. Browsers without the API get the message wash alone. */
function rangeOfText(container: Element, text: string): Range | null {
  const needle = text.replace(/\s+/g, " ").trim();
  if (needle.length === 0) return null;
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let flat = "";
  const at: Array<{ node: Text; offset: number }> = [];
  let lastSpace = true;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!lastSpace) {
      flat += " ";
      at.push({ node, offset: 0 });
      lastSpace = true;
    }
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      const char = data.charAt(i);
      const space = /\s/.test(char);
      if (space && lastSpace) continue;
      flat += space ? " " : char;
      at.push({ node, offset: i });
      lastSpace = space;
    }
  }
  const index = flat.indexOf(needle);
  if (index < 0) return null;
  const first = at[index];
  const last = at[index + needle.length - 1];
  if (first === undefined || last === undefined) return null;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  return range;
}

const HIGHLIGHT = "reply-source";
const WASH_STRENGTH = 34;
let wash: Animation | undefined;

export function lightReplySource(container: Element, text: string): void {
  if (typeof Highlight === "undefined" || !("highlights" in CSS)) return;
  const range = rangeOfText(container, text);
  if (!range) return;
  CSS.highlights.set(HIGHLIGHT, new Highlight(range));
  wash?.cancel();
  const reduced = reduceMotion();
  const edge = (reduced ? MOTION.reduced : MOTION.base) * 1000;
  const hold = CHAT_JUMP_WASH_MS;
  const total = hold + edge;
  const easing = cubicBezierCss(EASE_OUT);
  wash = container.animate(
    [
      { "--reply-wash": 0, offset: 0, easing },
      { "--reply-wash": WASH_STRENGTH, offset: edge / total },
      { "--reply-wash": WASH_STRENGTH, offset: hold / total, easing },
      { "--reply-wash": 0, offset: 1 }
    ] as Keyframe[],
    { duration: total, fill: "none" }
  );
  wash.finished.then(
    () => CSS.highlights.delete(HIGHLIGHT),
    () => {}
  );
}
