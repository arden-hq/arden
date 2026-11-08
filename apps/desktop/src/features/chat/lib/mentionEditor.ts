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
import { recipeBlanks } from "@/lib/recipes/blanks";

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
  const label = (session.name ?? "").trim() || "untitled chat";
  return (
    `<span class="composer-mention" data-chat-ref="${escapeHtml(session.public_ref ?? "")}" contenteditable="false">` +
    `${CHAT_ICON_SVG}<span class="composer-mention__label">${escapeHtml(label)}</span></span>`
  );
}

function blankHtml(name: string): string {
  return `<span class="composer-blank" data-blank="${escapeHtml(name)}">${escapeHtml(name)}</span>`;
}

export function insertBlank(root: HTMLElement, name: string): void {
  root.focus();
  document.execCommand("insertHTML", false, blankHtml(name));
  const blank = [...root.querySelectorAll<HTMLElement>("[data-blank]")].find(
    (node) => node.dataset.blank === name && node.textContent === name
  );
  if (!blank) return;
  const range = document.createRange();
  range.selectNodeContents(blank);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

export function renameBlanks(root: HTMLElement): void {
  for (const blank of root.querySelectorAll<HTMLElement>("[data-blank]")) {
    const text = blank.textContent;
    if (text === "") blank.remove();
    else if (blank.dataset.blank !== text) blank.dataset.blank = text;
  }
}

function unfilledBlank(node: HTMLElement): string | undefined {
  const blank = node.dataset.blank;
  return blank !== undefined && node.textContent === blank ? blank : undefined;
}

function atomicTokenLength(node: HTMLElement): number | undefined {
  const { mention, chatRef, reference } = node.dataset;
  if (!(mention || chatRef || reference)) return undefined;
  if (reference !== undefined) return reference.length;
  const name = mention ?? chatRef;
  return name === undefined ? undefined : name.length + 1;
}

export function serializeEditor(root: HTMLElement | DocumentFragment): string {
  let out = "";
  let lastWasBr = false;
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? "";
      out += value;
      if (value.length > 0) lastWasBr = false;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.reference) {
      out += node.dataset.reference;
      lastWasBr = false;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.mention) {
      out += `/${node.dataset.mention}`;
      lastWasBr = false;
      return;
    }
    if (node instanceof HTMLElement && node.dataset.chatRef) {
      out += `@${node.dataset.chatRef}`;
      lastWasBr = false;
      return;
    }
    const blank = node instanceof HTMLElement ? unfilledBlank(node) : undefined;
    if (blank !== undefined) {
      out += `{${blank}}`;
      lastWasBr = false;
      return;
    }
    if (node.nodeName === "BR") {
      out += "\n";
      lastWasBr = true;
      return;
    }
    node.childNodes.forEach(visit);
  };
  root.childNodes.forEach(visit);
  // A trailing <br> is Chrome's placeholder that keeps the last line
  // visible/editable, not content — "text<br>" is "text", "text<br><br>"
  // is "text\n", and a lone <br> is an empty editor.
  return lastWasBr ? out.slice(0, -1) : out;
}

export function caretOffset(root: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return serializeEditor(root).length;
  const range = sel.getRangeAt(0);
  if (!root.contains(range.endContainer)) return serializeEditor(root).length;
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.endContainer, range.endOffset);
  return serializeEditor(pre.cloneContents()).length;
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
    const blank = node instanceof HTMLElement ? unfilledBlank(node) : undefined;
    if (blank !== undefined) {
      const len = blank.length + 2;
      if (acc + len >= target) {
        found = boundaryAfter(node, target > acc);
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

/** Replace the serialized range [start, end) with an atomic mention token
 *  plus a trailing space, keeping the browser's undo stack intact. */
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
  sessions: SessionListItem[],
  blanks: "recipe" | "none" = "none"
): void {
  const refs = inlineReferences(draft);
  const renderPlain = (text: string) => {
    if (blanks === "none") return escapeHtml(text);
    let cursor = 0;
    let html = "";
    for (const blank of recipeBlanks(text)) {
      html += escapeHtml(text.slice(cursor, blank.start));
      html += blankHtml(text.slice(blank.start + 1, blank.end - 1));
      cursor = blank.end;
    }
    return html + escapeHtml(text.slice(cursor));
  };
  const renderText = (text: string) =>
    (splitMentions(text, skills, sessions) ?? [text])
      .map((segment) => {
        if (typeof segment === "string") return renderPlain(segment);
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
  root.innerHTML = pieces.join("");
}

const REFERENCE_ICONS = {
  automation: TimeScheduleIcon,
  memory: BookOpen01Icon,
  task: CheckListIcon,
  settings: Settings,
  space: Folder
};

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
            .filter(([key]) => key !== "key")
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
