import { nameText } from "@arden-hq/protocol/sessions";
import {
  BookOpen01Icon,
  CheckListIcon,
  Folder,
  TimeScheduleIcon,
  Settings
} from "@/components/iconData";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import {
  inlineReferences,
  referenceMarkdown,
  type EntityReference,
  type InlineReference
} from "@/lib/navigation/entityReferences";
import type { Skill } from "@arden-hq/protocol/skills";
import type { SessionListItem } from "@/api/types";
import { splitMentions } from "@/features/chat/lib/chatMentions";

const BOX_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
  '<path d="M12 22C11.1818 22 10.4002 21.6698 8.83693 21.0095C4.94564 19.3657 3 18.5438 3 17.1613C3 16.7742 3 10.0645 3 7M12 22C12.8182 22 13.5998 21.6698 15.1631 21.0095C19.0544 19.3657 21 18.5438 21 17.1613V7M12 22L12 11.3548" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M8.32592 9.69138L5.40472 8.27785C3.80157 7.5021 3 7.11423 3 6.5C3 5.88577 3.80157 5.4979 5.40472 4.72215L8.32592 3.30862C10.1288 2.43621 11.0303 2 12 2C12.9697 2 13.8712 2.4362 15.6741 3.30862L18.5953 4.72215C20.1984 5.4979 21 5.88577 21 6.5C21 7.11423 20.1984 7.5021 18.5953 8.27785L15.6741 9.69138C13.8712 10.5638 12.9697 11 12 11C11.0303 11 10.1288 10.5638 8.32592 9.69138Z" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M6 12L8 13" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M17 4L7 9" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function mentionHtml(skill: Skill): string {
  const label = skill.name.replace(/[_-]/g, " ");
  return (
    `<span class="composer-mention" data-mention="${escapeHtml(skill.name)}" contenteditable="false">` +
    `${BOX_ICON_SVG}<span class="composer-mention__label">${escapeHtml(label)}</span></span>`
  );
}

const CHAT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
  '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" stroke-linecap="round" stroke-linejoin="round"/>' +
  "</svg>";

function chatMentionHtml(session: SessionListItem): string {
  const label = (nameText(session.name) ?? "").trim() || "untitled chat";
  return (
    `<span class="composer-mention" data-chat-ref="${escapeHtml(session.public_ref ?? "")}" contenteditable="false">` +
    `${CHAT_ICON_SVG}<span class="composer-mention__label">${escapeHtml(label)}</span></span>`
  );
}

function atomicTokenLength(node: HTMLElement): number | undefined {
  const { mention, chatRef, reference } = node.dataset;
  if (!(mention || chatRef || reference)) return undefined;
  if (reference !== undefined) return reference.length;
  const name = mention ?? chatRef;
  return name === undefined ? undefined : name.length + 1;
}

function isBlockElement(node: Node): boolean {
  return node instanceof HTMLElement && (node.nodeName === "DIV" || node.nodeName === "P");
}

function isSentinelText(root: HTMLElement | DocumentFragment, node: Node, value: string): boolean {
  return root instanceof HTMLElement && value === "\n" && node.nextSibling === null;
}

export function serializeEditor(root: HTMLElement | DocumentFragment): string {
  let out = "";
  let lastWasSentinel = false;
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? "";
      if (value.length === 0) return;
      out += value;
      lastWasSentinel = isSentinelText(root, node, value);
      return;
    }
    if (node instanceof HTMLElement && node.dataset.reference) {
      out += node.dataset.reference;
      lastWasSentinel = false;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.mention) {
      out += `/${node.dataset.mention}`;
      lastWasSentinel = false;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.chatRef) {
      out += `@${node.dataset.chatRef}`;
      lastWasSentinel = false;
      return;
    }
    if (node.nodeName === "BR") {
      out += "\n";
      lastWasSentinel = true;
      return;
    }
    if (isBlockElement(node) && out.length > 0 && !out.endsWith("\n")) {
      out += "\n";
      lastWasSentinel = false;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  return lastWasSentinel ? out.slice(0, -1) : out;
}

export function caretOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return serializeEditor(root).length;
  const range = sel.getRangeAt(0);
  const { endContainer, endOffset } = range;
  if (!root.contains(endContainer)) return serializeEditor(root).length;
  let length = 0;
  let lastChar = "";
  let lastWasSentinel = false;
  let reached = false;
  const visit = (node: Node): void => {
    if (reached) return;
    if (node === endContainer) {
      if (node.nodeType === Node.TEXT_NODE) {
        const full = node.nodeValue ?? "";
        const value = full.slice(0, endOffset);
        if (value.length > 0) {
          length += value.length;
          lastChar = value.charAt(value.length - 1);
          lastWasSentinel = endOffset >= full.length && isSentinelText(root, node, full);
        }
      } else {
        const children = node.childNodes;
        const limit = Math.min(endOffset, children.length);
        for (let index = 0; index < limit; index += 1) {
          const child = children[index];
          if (child) visit(child);
        }
      }
      reached = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? "";
      if (value.length === 0) return;
      length += value.length;
      lastChar = value.charAt(value.length - 1);
      lastWasSentinel = isSentinelText(root, node, value);
      return;
    }
    if (node instanceof HTMLElement) {
      const tokenLength = atomicTokenLength(node);
      if (tokenLength !== undefined) {
        length += tokenLength;
        lastChar = "x";
        lastWasSentinel = false;
        return;
      }
    }
    if (node.nodeName === "BR") {
      length += 1;
      lastChar = "\n";
      lastWasSentinel = true;
      return;
    }
    if (isBlockElement(node) && length > 0 && lastChar !== "\n") {
      length += 1;
      lastChar = "\n";
      lastWasSentinel = false;
    }
    for (let child = node.firstChild; child !== null; child = child.nextSibling) {
      visit(child);
      if (reached) return;
    }
  };
  visit(root);
  return lastWasSentinel ? Math.max(0, length - 1) : length;
}

function domPosition(root: HTMLElement, target: number): { node: Node; offset: number } {
  let acc = 0;
  let found: { node: Node; offset: number } | null = null;
  const boundaryAfter = (node: Node, consumed: boolean) => {
    const range = document.createRange();
    if (consumed) range.setStartAfter(node);
    else range.setStartBefore(node);
    return { node: range.startContainer, offset: range.startOffset };
  };
  const visit = (node: Node): boolean => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.nodeValue?.length ?? 0;
      if (acc + len >= target) {
        found = { node, offset: target - acc };
        return true;
      }
      acc += len;
      return false;
    }
    const tokenLength = node instanceof HTMLElement ? atomicTokenLength(node) : undefined;
    if (tokenLength !== undefined) {
      if (acc + tokenLength >= target) {
        found = boundaryAfter(node, target > acc);
        return true;
      }
      acc += tokenLength;
      return false;
    }
    if (node.nodeName === "BR") {
      if (acc + 1 >= target) {
        found = boundaryAfter(node, target > acc);
        return true;
      }
      acc += 1;
      return false;
    }
    for (const child of Array.from(node.childNodes)) if (visit(child)) return true;
    return false;
  };
  visit(root);
  return found ?? { node: root, offset: root.childNodes.length };
}

function serializedRange(root: HTMLElement, start: number, end: number): Range {
  const a = domPosition(root, start);
  const b = domPosition(root, end);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  return range;
}

function selectSerializedRange(root: HTMLElement, start: number, end: number): void {
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(serializedRange(root, start, end));
}

export function insertMention(root: HTMLElement, start: number, end: number, skill: Skill): void {
  root.focus();
  selectSerializedRange(root, start, end);
  document.execCommand("insertHTML", false, `${mentionHtml(skill)} `);
}

export function insertChatMention(
  root: HTMLElement,
  start: number,
  end: number,
  session: SessionListItem
): void {
  root.focus();
  selectSerializedRange(root, start, end);
  document.execCommand("insertHTML", false, `${chatMentionHtml(session)} `);
}

export function renderDraft(
  root: HTMLElement,
  draft: string,
  skills: Skill[],
  sessions: SessionListItem[]
): void {
  const refs = inlineReferences(draft);
  const renderText = (text: string) =>
    (splitMentions(text, skills, sessions) ?? [text])
      .map((segment) => {
        if (typeof segment === "string") return escapeHtml(segment);
        return segment.kind === "skill"
          ? mentionHtml(segment.skill)
          : chatMentionHtml(segment.session);
      })
      .join("");
  let cursor = 0;
  const pieces: string[] = [];
  for (const reference of refs) {
    pieces.push(renderText(draft.slice(cursor, reference.start)), referenceHtml(reference));
    cursor = reference.end;
  }
  pieces.push(renderText(draft.slice(cursor)));
  if (draft.endsWith("\n")) pieces.push("<br>");
  root.innerHTML = pieces.join("");
}

const REFERENCE_ICONS = {
  automation: TimeScheduleIcon,
  memory: BookOpen01Icon,
  task: CheckListIcon,
  settings: Settings,
  space: Folder
};

const REACT_KEY_PROP = "key";

function referenceHtml(reference: Pick<InlineReference, "markdown" | "label" | "href">): string {
  const kind = parseAppDestinationHref(reference.href)?.kind;
  const icon =
    kind && kind in REFERENCE_ICONS
      ? REFERENCE_ICONS[kind as keyof typeof REFERENCE_ICONS]
      : undefined;
  const paths =
    icon
      ?.map(
        ([tag, attrs]) =>
          `<${tag} ${Object.entries(attrs)
            .filter(([key]) => key !== REACT_KEY_PROP)
            .map(
              ([key, value]) =>
                `${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}="${escapeHtml(String(value))}"`
            )
            .join(" ")}></${tag}>`
      )
      .join("") ?? "";
  const svg = paths ? `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">${paths}</svg>` : "";
  return `<span class="composer-mention" data-reference="${escapeHtml(reference.markdown)}" data-reference-href="${escapeHtml(reference.href)}" contenteditable="false" title="${escapeHtml(reference.href)}">${svg}<span class="composer-mention__label">${escapeHtml(reference.label)}</span></span>`;
}

export function insertEntityReference(
  root: HTMLElement,
  start: number,
  end: number,
  reference: Pick<EntityReference, "label" | "href">
): void {
  root.focus();
  selectSerializedRange(root, start, end);
  document.execCommand(
    "insertHTML",
    false,
    `${referenceHtml({ ...reference, markdown: referenceMarkdown(reference) })} `
  );
}

export function pasteEditorText(root: HTMLElement, text: string): void {
  const fragment = document.createElement("div");
  renderDraft(fragment, text, [], []);
  root.focus();
  document.execCommand("insertHTML", false, fragment.innerHTML);
}
