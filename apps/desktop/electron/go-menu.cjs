/**
 * The shortcuts are shown, not registered: a registered one would take the key
 * before the page sees it, and the page's key handler is the one that does the
 * work (and the ⌘ hold that opens the Space switcher must see the digit).
 */

const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { fieldOf } = require("./unknown.cjs");
const { clipLine, cutText } = require("./vendor/std.cjs");

const GO_MENU_ID = "go";
const NAME_MAX = 40;
const MAX_WIRE_SPACES = 200;
const NUMBERED = 9;

/**
 * @typedef {Readonly<{ key: string, title: string }>} GoSpace
 * @typedef {import("./ipc-payloads.cjs").GoAction} GoAction
 * @typedef {Readonly<
 *   | { type: "separator" }
 *   | { type: "item", label: string, accelerator: string | undefined, action: GoAction }
 * >} GoMenuItem
 */

/** @param {string} title */
function shortTitle(title) {
  return clipLine(title, NAME_MAX) || "Untitled space";
}

/**
 * @param {readonly GoSpace[]} spaces
 * @returns {GoMenuItem[]}
 */
function goMenuItems(spaces) {
  /** @type {GoMenuItem} */
  const separator = { type: "separator" };
  /** @type {(label: string, accelerator: string | undefined, action: GoAction) => GoMenuItem} */
  const item = (label, accelerator, action) => ({ type: "item", label, accelerator, action });
  return [
    item("Home", "Shift+CommandOrControl+H", { kind: "home" }),
    ...(spaces.length === 0 ? [] : [separator]),
    ...spaces.map((space, index) =>
      item(
        shortTitle(space.title),
        index < NUMBERED ? `CommandOrControl+${index + 1}` : undefined,
        {
          kind: "space",
          key: space.key
        }
      )
    ),
    separator,
    item("Automations", "Shift+CommandOrControl+A", { kind: "place", place: "automations" }),
    item("Memory", "Shift+CommandOrControl+M", { kind: "place", place: "memory" }),
    separator,
    item("Back", "CommandOrControl+[", { kind: "back" }),
    item("Forward", "CommandOrControl+]", { kind: "forward" })
  ];
}

/** @param {unknown} value @returns {GoSpace[]} */
function parseGoSpaces(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_WIRE_SPACES).flatMap((entry) => {
    const key = fieldOf(entry, "key");
    const title = fieldOf(entry, "title");
    if (typeof key !== "string" || key.length === 0 || key.length > 300) return [];
    return [{ key, title: typeof title === "string" ? cutText(title, 500, { suffix: "" }) : "" }];
  });
}

/**
 * @param {{
 *   Menu: typeof import("electron").Menu,
 *   MenuItem: typeof import("electron").MenuItem,
 *   showMainWindow: () => import("electron").BrowserWindow | null,
 * }} options
 */
function createGoMenu({ Menu, MenuItem, showMainWindow }) {
  let current = "";
  /** @type {import("electron").WebContents | undefined} */
  let listening;
  /** @type {GoAction | undefined} */
  let pending;

  /** @param {GoAction} action */
  function act(action) {
    const contents = showMainWindow()?.webContents;
    if (!contents || contents.isDestroyed()) return;
    if (contents === listening && !contents.isLoading())
      contents.send(ipc.go.onNavigate.channel, action);
    else pending = action;
  }

  /** @param {readonly GoSpace[]} spaces */
  function show(spaces) {
    const items = goMenuItems(spaces);
    const key = JSON.stringify(items);
    const menu = Menu.getApplicationMenu();
    if (!menu || key === current) return;
    current = key;
    const go = new MenuItem({
      id: GO_MENU_ID,
      label: "Go",
      submenu: Menu.buildFromTemplate(
        items.map((entry) =>
          entry.type === "separator"
            ? { type: "separator" }
            : {
                label: entry.label,
                ...(entry.accelerator === undefined
                  ? {}
                  : { accelerator: entry.accelerator, registerAccelerator: false }),
                click: () => act(entry.action)
              }
        )
      )
    });
    // A built menu cannot drop an item, so the bar is rebuilt around the same
    // top-level items: the other menus keep their identity and their state.
    const rest = menu.items.filter((entry) => entry.id !== GO_MENU_ID);
    // The built menu reports the role lower-cased, not as the template spells it.
    const view = rest.findIndex(
      (entry) => /** @type {string | undefined} */ (entry.role) === "viewmenu"
    );
    const at = view === -1 ? rest.length : view + 1;
    Menu.setApplicationMenu(Menu.buildFromTemplate([...rest.slice(0, at), go, ...rest.slice(at)]));
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.go>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipc.go,
      {
        setSpaces: (event, value) => {
          show(parseGoSpaces(value));
          listening = event.sender;
          if (pending === undefined) return;
          event.sender.send(ipc.go.onNavigate.channel, pending);
          pending = undefined;
        }
      },
      trust
    );
  }

  return {
    registerIpc,
    reset: () => {
      listening = undefined;
      show([]);
    }
  };
}

module.exports = { createGoMenu };
