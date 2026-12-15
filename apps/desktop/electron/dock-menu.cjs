const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { fieldOf } = require("./unknown.cjs");
const { clipLine, cutText } = require("./vendor/std.cjs");

const path = require("node:path");

const ICON_DIR = path.join(__dirname, "icons");
const DOCK_ICON_PATH = path.join(ICON_DIR, "arden-dock-1024.png");
const DARK_DOCK_ICON_PATH = path.join(ICON_DIR, "arden-dock-dark-1024.png");
const MAX_CHATS = 5;
const NAME_MAX = 40;
const MAX_WIRE_CHATS = 50;
const DOCK_ACTION_KIND = Object.freeze({ newSpace: "new-space" });

/**
 * @typedef {Readonly<{ id: string, name: string, detail?: string }>} DockChat
 * @typedef {Readonly<{ needsYou: readonly DockChat[], working: readonly DockChat[] }>} DockChats
 * @typedef {Readonly<{ kind: "new-space" } | { kind: "open-chat", sessionId: string }>} DockAction
 * @typedef {Readonly<{ type: "separator" } | { type: "item", label: string, action: DockAction }>} DockMenuItem
 */

/** @type {DockChats} */
const NO_CHATS = { needsYou: [], working: [] };

/** @param {string} name */
function shortName(name) {
  return clipLine(name, NAME_MAX) || "Untitled chat";
}

/**
 * @param {DockChats} chats
 * @returns {DockMenuItem[]}
 */
function dockMenuItems(chats) {
  const seen = new Set();
  /** @type {DockMenuItem[]} */
  const rows = [];
  for (const [list, word] of /** @type {const} */ ([
    [chats.needsYou, "asking"],
    [chats.working, "working"]
  ])) {
    for (const chat of list) {
      if (rows.length === MAX_CHATS || seen.has(chat.id)) continue;
      seen.add(chat.id);
      rows.push({
        type: "item",
        label: `${shortName(chat.name)} — ${word}`,
        action: { kind: "open-chat", sessionId: chat.id }
      });
    }
  }
  return [
    { type: "item", label: "New Space", action: { kind: "new-space" } },
    ...(rows.length === 0 ? [] : [/** @type {DockMenuItem} */ ({ type: "separator" }), ...rows])
  ];
}

/** @param {unknown} value @returns {DockChat[]} */
function parseChatList(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_WIRE_CHATS).flatMap((entry) => {
    const id = fieldOf(entry, "id");
    const name = fieldOf(entry, "name");
    const detail = fieldOf(entry, "detail");
    if (typeof id !== "string" || id.length === 0 || id.length > 300) return [];
    const cleanDetail =
      typeof detail === "string" ? cutText(detail, 500, { suffix: "" }).trim() : "";
    return [
      {
        id,
        name: typeof name === "string" ? cutText(name, 500, { suffix: "" }) : "",
        ...(cleanDetail ? { detail: cleanDetail } : {})
      }
    ];
  });
}

/** @param {unknown} value @returns {DockChats} */
function parseDockChats(value) {
  return {
    needsYou: parseChatList(fieldOf(value, "needsYou")),
    working: parseChatList(fieldOf(value, "working"))
  };
}

/**
 * @param {{
 *   dock: import("electron").Dock | undefined,
 *   Menu: typeof import("electron").Menu,
 *   showMainWindow: () => import("electron").BrowserWindow | null,
 *   preserveBadge?: boolean,
 *   onChatsChange?: (chats: DockChats) => void,
 * }} options
 */
function createDockMenu({ dock, Menu, showMainWindow, preserveBadge = false, onChatsChange }) {
  let current = "";
  let currentBadge = "";
  /** @type {import("electron").WebContents | undefined} */
  let listening;
  /** @type {DockAction | undefined} */
  let pending;

  /** @param {import("electron").WebContents} contents @param {DockAction} action */
  function deliver(contents, action) {
    if (action.kind === DOCK_ACTION_KIND.newSpace) contents.send(ipc.dock.onNewSpace.channel);
    else contents.send(ipc.dock.onOpenChat.channel, action.sessionId);
  }

  /** @param {DockAction} action */
  function act(action) {
    const contents = showMainWindow()?.webContents;
    if (!contents || contents.isDestroyed()) return;
    if (contents === listening && !contents.isLoading()) deliver(contents, action);
    else pending = action;
  }

  /** @param {DockChats} chats */
  function show(chats) {
    onChatsChange?.(chats);
    if (!dock) return;
    if (!preserveBadge) {
      const nextBadge = chats.needsYou.length > 0 ? String(chats.needsYou.length) : "";
      if (nextBadge !== currentBadge) {
        currentBadge = nextBadge;
        dock.setBadge(nextBadge);
      }
    }
    const items = dockMenuItems(chats);
    const key = JSON.stringify(items);
    if (key === current) return;
    current = key;
    dock.setMenu(
      Menu.buildFromTemplate(
        items.map((item) =>
          item.type === "separator"
            ? { type: "separator" }
            : { label: item.label, click: () => act(item.action) }
        )
      )
    );
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.dock>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.dock,
      {
        setChats: (event, value) => {
          show(parseDockChats(value));
          listening = event.sender;
          if (pending === undefined) return;
          deliver(event.sender, pending);
          pending = undefined;
        }
      },
      trust
    );
  }

  return {
    registerIpc,
    openChat: (/** @type {string} */ sessionId) => act({ kind: "open-chat", sessionId }),
    reset: () => {
      listening = undefined;
      show(NO_CHATS);
    }
  };
}

/** @param {{ app: import("electron").App, nativeTheme: import("electron").NativeTheme }} options */
function createDockIcon({ app, nativeTheme }) {
  function update() {
    if (!app.dock) return;
    app.dock.setIcon(nativeTheme.shouldUseDarkColors ? DARK_DOCK_ICON_PATH : DOCK_ICON_PATH);
  }
  return {
    start() {
      update();
      nativeTheme.on("updated", update);
    },
    stop() {
      nativeTheme.off("updated", update);
    }
  };
}

module.exports = { createDockIcon, createDockMenu };
