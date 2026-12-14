import { UI_ROLE } from "@/stores/message-types";
import { SEPARATOR } from "@/lib/menu/model";
import { selectSettledSession } from "@/stores/session-sets";
import { copyEntry } from "@/lib/menu/menuEntries";
import { parseAppDestinationHref } from "@/lib/navigation/appDestination";
import { fileItems } from "@/actions/localFiles";
import { fileName } from "@/lib/navigation/fileLocation";
import { copy } from "@/lib/menu/fileMenuItems";
import { entityHref, referenceMarkdown } from "@/lib/navigation/entityReferences";
import { ownedItems, type NativeMenuResolver } from "@/lib/menu/nativeContextMenu";
import { useStore } from "@/stores";
import {
  addToMessage,
  composer,
  editMessage,
  answerBlockOwner,
  messageCopyText,
  replyToMessage,
  replyToSelection,
  selectionReplyTarget
} from "@/features/chat";

const textOf = (element: Element): string =>
  (element.textContent ?? "").replace(/\s+/g, " ").trim();

const localFile: NativeMenuResolver = (target) => {
  const element = target.closest<HTMLElement>("[data-local-file-path]");
  const path = element?.dataset.localFilePath;
  if (!element || !path) return null;
  return fileItems(path, element instanceof HTMLAnchorElement ? () => element.click() : undefined);
};

const memoryLink: NativeMenuResolver = (target) => {
  const link = target.closest<HTMLElement>("[data-memory-path]");
  const path = link?.dataset.memoryPath;
  if (!link || !path) return null;
  const href = entityHref("memory", path);
  return [
    { id: "open", label: "Open", run: () => link.click() },
    ...addToMessage({ label: textOf(link) || fileName(path), href }),
    SEPARATOR,
    { id: "copy-path", label: "Copy path", run: () => copy(path) },
    copyEntry("copy-link", "Copy link", href)
  ];
};

const destinationLink: NativeMenuResolver = (target) => {
  const link = target.closest<HTMLAnchorElement>("a[href^='arden:']");
  const href = link?.getAttribute("href");
  const destination = parseAppDestinationHref(href ?? undefined);
  if (!link || !href || !destination) return null;
  const label = textOf(link);
  return [
    { id: "open", label: "Open", run: () => link.click() },
    ...addToMessage({ label, href }),
    SEPARATOR,
    copyEntry("copy-link", "Copy link", href),
    {
      id: "copy-markdown",
      label: "Copy as Markdown",
      run: () => copy(referenceMarkdown({ label, href }))
    },
    ...(label ? [{ id: "copy-name", label: "Copy name", run: () => copy(label) }] : [])
  ];
};

const composerToken: NativeMenuResolver = (target) => {
  const token = target.closest<HTMLElement>("#message-input .composer-mention");
  if (!token) return null;
  const href = token.dataset.referenceHref;
  return [
    { id: "open", label: "Open", run: () => token.click() },
    ...(href ? [copyEntry("copy-link", "Copy link", href)] : []),
    SEPARATOR,
    {
      id: "remove",
      label: "Remove",
      run: () => {
        const input = composer();
        if (!input) return;
        const range = document.createRange();
        range.selectNode(token);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        input.focus();
        document.execCommand("delete");
      }
    }
  ];
};

const selectedWords: NativeMenuResolver = () => {
  const target = selectionReplyTarget();
  if (!target) return null;
  return [
    {
      id: "reply-selection",
      label: "Reply to selection",
      run: () => replyToSelection(selectionReplyTarget())
    }
  ];
};

const codeBlock: NativeMenuResolver = (target) => {
  const pre = target.closest("pre");
  if (!pre || !pre.closest(".board-chat__lane") || !document.getSelection()?.isCollapsed)
    return null;
  const code = pre.querySelector("code") ?? pre;
  const text = code.textContent ?? "";
  const language = /language-([\w+-]+)/.exec(code.className)?.[1] ?? "";
  return [
    { id: "copy-code", label: "Copy code", run: () => copy(text) },
    {
      id: "copy-markdown",
      label: "Copy as Markdown",
      run: () => copy(`\`\`\`${language}\n${text.replace(/\n$/, "")}\n\`\`\``)
    }
  ];
};

function messageHref(id: string): string | null {
  const state = useStore.getState();
  const session = selectSettledSession(state);
  const turnId = state.messages.get(id)?.turnId;
  if (!session?.public_ref) return null;
  const ref = encodeURIComponent(session.public_ref);
  return turnId ? `arden:session/${ref}/${encodeURIComponent(turnId)}` : `arden:session/${ref}`;
}

const chatMessage: NativeMenuResolver = (target) => {
  if (!document.getSelection()?.isCollapsed || target.closest("a, button, img, [contenteditable]"))
    return null;
  const article = target.closest<HTMLElement>(
    ".board-chat__lane article.board-assistant[data-id], .board-chat__lane article.board-user[data-id]"
  );
  const id = article?.dataset.id;
  const message = id ? useStore.getState().messages.get(id) : undefined;
  if (!article || !id || !message?.content.trim()) return null;
  const role = article.classList.contains("board-user") ? "user" : "assistant";
  const prose = article.querySelector(
    role === UI_ROLE.user ? ".board-user__bubble" : ".board-assistant__prose"
  );
  const href = messageHref(id);
  return [
    { id: "reply", label: "Reply", run: () => replyToMessage(id, role) },
    ...(role === UI_ROLE.user
      ? [{ id: "edit", label: "Edit and resend", run: () => editMessage(id) }]
      : []),
    SEPARATOR,
    {
      id: "copy-message",
      label: "Copy message",
      run: () => {
        const state = useStore.getState();
        const owner = answerBlockOwner(state.messages, state.order, id);
        void messageCopyText(
          state.currentSessionId,
          owner.messageId,
          message.content,
          owner.blockIndexOffset
        ).then(copy);
      }
    },
    ...(prose
      ? [
          {
            id: "copy-plain-text",
            label: "Copy as plain text",
            run: () => copy((prose as HTMLElement).innerText.trim())
          }
        ]
      : []),
    ...(href ? [{ id: "copy-link", label: "Copy link to message", run: () => copy(href) }] : [])
  ];
};

export const APP_CONTEXT_MENU: readonly NativeMenuResolver[] = [
  composerToken,
  localFile,
  memoryLink,
  destinationLink,
  ownedItems,
  selectedWords,
  codeBlock,
  chatMessage
];
