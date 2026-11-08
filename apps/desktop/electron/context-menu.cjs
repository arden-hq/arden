/**
 * The native right-click menu for text, links and images. Electron shows no
 * menu unless the host builds one.
 *
 * What only the renderer knows about the spot under the cursor — a file, a
 * Task, a message — it reports as its own items on the DOM contextmenu event,
 * which reaches main before the native context-menu event for that click.
 */

const { quoted } = require("./vendor/std.cjs");
const { ipcContract, defineHandlers } = require("./ipc-contract.cjs");
const { isRecord } = require("./unknown.cjs");

/** @typedef {import("electron").MenuItemConstructorOptions} MenuEntry */
/**
 * @typedef {{
 *   openLink(url: string, behavior?: import("./link-policy.cjs").LinkOpenBehavior): void,
 *   copyText(text: string): void,
 *   copyImageAt(x: number, y: number): void,
 *   saveImage(url: string): void,
 *   lookUp(): void,
 *   replaceMisspelling(word: string): void,
 *   learnSpelling(word: string): void,
 *   command(id: string): void,
 * }} ContextMenuActions
 */

const WEB_LINK = /^https?:/i;
const MAIL_LINK = /^mailto:/i;
const LOOK_UP_MAX = 24;
const SUGGESTIONS_MAX = 5;

/** @param {string} text @param {string} url */
function markdownLink(text, url) {
  const label = text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/([[\]\\])/g, "\\$1");
  return `[${label}](${url})`;
}

const MAX_APP_ITEMS = 40;

/**
 * @param {unknown} items
 * @param {(id: string) => void} command
 * @param {number} [depth]
 * @returns {MenuEntry[]}
 */
function appItems(items, command, depth = 0) {
  if (!Array.isArray(items) || depth > 1) return [];
  return items.slice(0, MAX_APP_ITEMS).flatMap(
    /** @returns {MenuEntry[]} */ (/** @type {unknown} */ item) => {
      if (!isRecord(item)) return [];
      if (item.type === "separator") return [{ type: "separator" }];
      if (typeof item.label !== "string" || !item.label) return [];
      if (Array.isArray(item.submenu)) {
        const submenu = appItems(item.submenu, command, depth + 1);
        return submenu.length ? [{ label: item.label, submenu }] : [];
      }
      const id = item.id;
      if (typeof id !== "string") return [];
      return [{ label: item.label, enabled: item.enabled !== false, click: () => command(id) }];
    }
  );
}

/**
 * @param {import("electron").ContextMenuParams} params
 * @param {ContextMenuActions} actions
 * @param {{ platform: string, items?: unknown, browserAvailable?: boolean }} context
 * @returns {MenuEntry[]}
 */
function contextMenuTemplate(params, actions, { platform, items = [], browserAvailable = false }) {
  const mac = platform === "darwin";
  const flags = params.editFlags ?? {};
  const selection = params.selectionText?.trim() ?? "";
  const link = params.linkURL ?? "";
  const linkText = params.linkText?.trim() ?? "";
  const webLink = WEB_LINK.test(link);
  /** @type {MenuEntry[][]} */
  const groups = [];

  const app = appItems(items, actions.command);
  if (app.length) groups.push(app);

  if (params.isEditable && params.misspelledWord) {
    const suggestions = (params.dictionarySuggestions ?? []).slice(0, SUGGESTIONS_MAX);
    groups.push([
      ...(suggestions.length
        ? suggestions.map((word) => ({
            label: word,
            click: () => actions.replaceMisspelling(word)
          }))
        : [{ label: "No Guesses Found", enabled: false }]),
      { label: "Learn Spelling", click: () => actions.learnSpelling(params.misspelledWord) }
    ]);
  }

  if (webLink) {
    groups.push([
      { label: "Open Link", click: () => actions.openLink(link) },
      {
        label: "Open in",
        submenu: [
          ...(browserAvailable
            ? [{ label: "Arden Browser", click: () => actions.openLink(link, "arden") }]
            : []),
          { label: "Default Browser", click: () => actions.openLink(link, "system") }
        ]
      }
    ]);
    groups.push([
      {
        label: "Copy",
        submenu: [
          { label: "Link", click: () => actions.copyText(link) },
          ...(linkText
            ? [
                { label: "Link Text", click: () => actions.copyText(linkText) },
                {
                  label: "Markdown Link",
                  click: () => actions.copyText(markdownLink(linkText, link))
                }
              ]
            : [])
        ]
      },
      ...(mac ? [{ role: /** @type {const} */ ("shareMenu"), sharingItem: { urls: [link] } }] : [])
    ]);
  } else if (MAIL_LINK.test(link)) {
    groups.push([
      {
        label: "Copy Email Address",
        click: () => actions.copyText(link.replace(MAIL_LINK, "").split("?")[0])
      }
    ]);
  }

  if (params.mediaType === "image" && params.hasImageContents) {
    groups.push([
      { label: "Copy Image", click: () => actions.copyImageAt(params.x, params.y) },
      ...(WEB_LINK.test(params.srcURL ?? "")
        ? [{ label: "Copy Image Address", click: () => actions.copyText(params.srcURL) }]
        : []),
      ...(/^(https?|data):/i.test(params.srcURL ?? "")
        ? [{ label: "Save Image As…", click: () => actions.saveImage(params.srcURL) }]
        : [])
    ]);
  }

  if (selection) {
    groups.push([
      ...(mac
        ? [
            {
              label: `Look Up ${quoted(selection, LOOK_UP_MAX, { atWord: true })}`,
              click: () => actions.lookUp()
            }
          ]
        : []),
      {
        label: "Search with Google",
        click: () =>
          actions.openLink(`https://www.google.com/search?q=${encodeURIComponent(selection)}`)
      }
    ]);
  }

  if (params.isEditable) {
    groups.push([
      { role: "cut", enabled: Boolean(flags.canCut) },
      { role: "copy", enabled: Boolean(flags.canCopy) },
      { role: "paste", enabled: Boolean(flags.canPaste) },
      ...(flags.canEditRichly
        ? [{ role: /** @type {const} */ ("pasteAndMatchStyle"), enabled: Boolean(flags.canPaste) }]
        : [])
    ]);
    groups.push([{ role: "selectAll", enabled: flags.canSelectAll !== false }]);
  } else if (selection) {
    groups.push([{ role: "copy" }]);
  }

  if (selection && mac) {
    groups.push([
      ...(webLink
        ? []
        : [{ role: /** @type {const} */ ("shareMenu"), sharingItem: { texts: [selection] } }]),
      { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] }
    ]);
  }

  return groups.flatMap((group, index) =>
    index === 0 ? group : [{ type: "separator" }, ...group]
  );
}

/**
 * @param {{
 *   Menu: Pick<typeof import("electron").Menu, "buildFromTemplate">,
 *   clipboard: Pick<import("electron").Clipboard, "writeText">,
 *   openLink: (url: string, behavior?: import("./link-policy.cjs").LinkOpenBehavior) => Promise<unknown>,
 *   browserAvailable: () => boolean,
 * }} options
 */
function createContextMenus({ Menu, clipboard, openLink, browserAvailable }) {
  /** @type {WeakMap<import("electron").WebContents, unknown>} */
  const described = new WeakMap();

  /** @param {import("electron").WebContents} webContents */
  function install(webContents) {
    webContents.on("context-menu", (_event, params) => {
      const items = described.get(webContents);
      described.delete(webContents);
      const template = contextMenuTemplate(
        params,
        {
          openLink: (url, behavior) => {
            void openLink(url, behavior);
          },
          copyText: (text) => clipboard.writeText(text),
          copyImageAt: (x, y) => webContents.copyImageAt(x, y),
          // With no will-download handler, Electron asks where to save.
          saveImage: (url) => webContents.downloadURL(url),
          lookUp: () => webContents.showDefinitionForSelection(),
          replaceMisspelling: (word) => webContents.replaceMisspelling(word),
          learnSpelling: (word) => webContents.session.addWordToSpellCheckerDictionary(word),
          command: (command) => webContents.send(ipcContract.contextMenu.onCommand.channel, command)
        },
        { platform: process.platform, items, browserAvailable: browserAvailable() }
      );
      if (template.length === 0) return;
      Menu.buildFromTemplate(template).popup();
    });
  }

  /**
   * @param {import("electron").WebContents} webContents
   * @param {unknown} items
   */
  function describe(webContents, items) {
    described.set(webContents, items);
  }

  /** @param {import("electron").IpcMain} ipcMain @param {import("./ipc-contract-types.cjs").TrustPolicies<typeof ipcContract.contextMenu>} trust */
  function registerIpc(ipcMain, trust) {
    defineHandlers(
      ipcMain,
      ipcContract.contextMenu,
      {
        describe: (event, items) => describe(event.sender, items)
      },
      trust
    );
  }

  return { install, registerIpc };
}

module.exports = { createContextMenus };
