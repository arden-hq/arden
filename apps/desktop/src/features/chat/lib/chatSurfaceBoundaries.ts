import { joinsChatSurfaces, readChatGroupMark } from "@/domain/chat/chatGroups";
import { CHAT_ROLE, type ChatRole } from "@/domain/chat/chatRole";
import { CSS_POSITION, CSS_VISIBILITY } from "@/lib/dom/cssValues";
import { RELATIVE_SIDE, type RelativeSide } from "@/lib/relativeSide";

const ROLES =
  '[data-chat-role="user"], [data-chat-role="agent"], [data-chat-role="system"], [data-chat-role="work"]';
const OBSERVED_ATTRIBUTES = [
  "class",
  "style",
  "hidden",
  "data-chat-role",
  "data-group-turn",
  "data-group-run",
  "data-group-at",
  "data-group-until",
  "data-group-continues"
];

export function observeChatSurfaceBoundaries(root: HTMLElement): () => void {
  const project = () => projectChatSurfaceBoundaries(root);
  const mutations = new MutationObserver(project);
  mutations.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: OBSERVED_ATTRIBUTES
  });
  const size = new ResizeObserver(project);
  size.observe(root);
  project();
  return () => {
    mutations.disconnect();
    size.disconnect();
  };
}

function projectChatSurfaceBoundaries(root: HTMLElement): void {
  const allSurfaces = [...root.querySelectorAll<HTMLElement>(ROLES)];
  const surfaces = allSurfaces.filter(
    (surface) =>
      surface.offsetParent !== null &&
      getComputedStyle(surface).visibility !== CSS_VISIBILITY.hidden
  );
  const start = new Set<HTMLElement>();
  const end = new Set<HTMLElement>();
  const boundaries = new Map<HTMLElement, "stack" | "block">();
  for (let index = 1; index < surfaces.length; index++) {
    const above = surfaces[index - 1];
    const below = surfaces[index];
    if (above === undefined || below === undefined) continue;
    const boundary = boundaryTarget(root, above, below);
    if (boundary === null) continue;
    const aboveRole = filledRole(above.dataset.chatRole);
    const belowRole = filledRole(below.dataset.chatRole);
    if (aboveRole === CHAT_ROLE.user && below.dataset.chatRole === CHAT_ROLE.work) {
      boundaries.set(boundary, "block");
      continue;
    }
    if (aboveRole === null || belowRole === null) continue;
    const joins = joinsChatSurfaces(
      aboveRole,
      belowRole,
      readChatGroupMark(above),
      readChatGroupMark(below)
    );
    boundaries.set(boundary, joins ? "stack" : "block");
    if (joins) {
      end.add(above);
      start.add(below);
    }
  }
  for (const surface of allSurfaces) {
    setAttribute(surface, "data-chat-join-start", start.has(surface) ? "" : null);
    setAttribute(surface, "data-chat-join-end", end.has(surface) ? "" : null);
  }
  for (const target of root.querySelectorAll<HTMLElement>("[data-chat-boundary]")) {
    if (!boundaries.has(target)) target.removeAttribute("data-chat-boundary");
  }
  for (const [target, value] of boundaries) setAttribute(target, "data-chat-boundary", value);
}

type FilledRole = Exclude<ChatRole, typeof CHAT_ROLE.work>;

const isFilledRole = (value: string | undefined): value is FilledRole =>
  value === CHAT_ROLE.user || value === CHAT_ROLE.agent || value === CHAT_ROLE.system;

function filledRole(value: string | undefined): FilledRole | null {
  return isFilledRole(value) ? value : null;
}

function setAttribute(element: HTMLElement, name: string, value: string | null): void {
  if (value === null) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

function boundaryTarget(
  root: HTMLElement,
  above: HTMLElement,
  below: HTMLElement
): HTMLElement | null {
  for (
    let parent = above.parentElement;
    parent !== null && root.contains(parent);
    parent = parent.parentElement
  ) {
    if (!parent.contains(below)) continue;
    if (!parent.matches(".board-phase, .board-turn, .ask-timeline, .chat-proposals")) return null;
    const aboveChild = directChild(parent, above);
    const belowChild = directChild(parent, below);
    if (aboveChild === belowChild || aboveChild === null || belowChild === null) return null;
    if (!nothingBeside(above, parent, "after") || !nothingBeside(below, parent, "before"))
      return null;
    for (
      let sibling = aboveChild.nextElementSibling;
      sibling !== belowChild;
      sibling = sibling?.nextElementSibling ?? null
    ) {
      if (sibling === null) return null;
      if (visibleContent(sibling)) return null;
    }
    return belowChild;
  }
  return null;
}

function nothingBeside(node: HTMLElement, stop: HTMLElement, side: RelativeSide): boolean {
  for (let current = node; current.parentElement !== stop;) {
    for (
      let sibling =
        side === RELATIVE_SIDE.after ? current.nextElementSibling : current.previousElementSibling;
      sibling !== null;
      sibling =
        side === RELATIVE_SIDE.after ? sibling.nextElementSibling : sibling.previousElementSibling
    ) {
      if (visibleContent(sibling)) return false;
    }
    if (current.parentElement === null) return false;
    current = current.parentElement;
  }
  return true;
}

function visibleContent(element: Element): boolean {
  if (!(element instanceof HTMLElement) || element.offsetHeight === 0) return false;
  const position = getComputedStyle(element).position;
  return position !== CSS_POSITION.absolute && position !== CSS_POSITION.fixed;
}

function directChild(parent: HTMLElement, descendant: HTMLElement): HTMLElement | null {
  let node = descendant;
  while (node.parentElement !== parent) {
    if (node.parentElement === null) return null;
    node = node.parentElement;
  }
  return node;
}
