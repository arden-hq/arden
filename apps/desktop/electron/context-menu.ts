import type {
  Clipboard,
  ContextMenuParams,
  IpcMain,
  Menu,
  MenuItemConstructorOptions,
  WebContents
} from "electron";
import { defineHandlers, ipcContract } from "./ipc-contract.cjs";
import type { TrustPolicies } from "./ipc-contract-types.cjs";
import type { LinkOpenBehavior } from "./link-policy.cjs";
import { MENU_ITEM_TYPE } from "./menu-values.cjs";
import { MEDIA_TYPE } from "./permission-values.cjs";
import { isRecord } from "./unknown.cjs";
import { quoted } from "./vendor/std.cjs";

interface ContextMenuActions {
  openLink(url: string, behavior?: LinkOpenBehavior): void;
  copyText(text: string): void;
  copyImageAt(x: number, y: number): void;
  saveImage(url: string): void;
  lookUp(): void;
  replaceMisspelling(word: string): void;
  learnSpelling(word: string): void;
  command(id: string): void;
}

export interface ContextMenuHost {
  readonly install: (webContents: WebContents) => void;
  readonly registerIpc: (
    ipcMain: IpcMain,
    trust: TrustPolicies<typeof ipcContract.contextMenu>
  ) => void;
}

const WEB_LINK = /^https?:/i;
const MAIL_LINK = /^mailto:/i;
const LOOK_UP_MAX = 24;
const SUGGESTIONS_MAX = 5;
const MAX_APP_ITEMS = 40;

function markdownLink(text: string, url: string): string {
  const label = text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/([[\]\\])/g, "\\$1");
  return `[${label}](${url})`;
}

function appItems(
  items: unknown,
  command: (id: string) => void,
  depth = 0
): MenuItemConstructorOptions[] {
  if (!Array.isArray(items) || depth > 1) return [];
  return items.slice(0, MAX_APP_ITEMS).flatMap((item: unknown): MenuItemConstructorOptions[] => {
    if (!isRecord(item)) return [];
    if (item.type === MENU_ITEM_TYPE.separator) return [{ type: "separator" }];
    if (typeof item.label !== "string" || !item.label) return [];
    if (Array.isArray(item.submenu)) {
      const submenu = appItems(item.submenu, command, depth + 1);
      return submenu.length ? [{ label: item.label, submenu }] : [];
    }
    const id = item.id;
    if (typeof id !== "string") return [];
    return [{ label: item.label, enabled: item.enabled !== false, click: () => command(id) }];
  });
}

function contextMenuTemplate(
  params: ContextMenuParams,
  actions: ContextMenuActions,
  { items = [], browserAvailable = false }: { items?: unknown; browserAvailable?: boolean }
): MenuItemConstructorOptions[] {
  const flags = params.editFlags ?? {};
  const selection = params.selectionText?.trim() ?? "";
  const link = params.linkURL ?? "";
  const linkText = params.linkText?.trim() ?? "";
  const webLink = WEB_LINK.test(link);
  const groups: MenuItemConstructorOptions[][] = [];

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
      { role: "shareMenu", sharingItem: { urls: [link] } }
    ]);
  } else if (MAIL_LINK.test(link)) {
    const address = link.replace(MAIL_LINK, "").split("?")[0] ?? "";
    groups.push([{ label: "Copy Email Address", click: () => actions.copyText(address) }]);
  }

  if (params.mediaType === MEDIA_TYPE.image && params.hasImageContents) {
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
      {
        label: `Look Up ${quoted(selection, LOOK_UP_MAX, { atWord: true })}`,
        click: () => actions.lookUp()
      },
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
        ? [{ role: "pasteAndMatchStyle" as const, enabled: Boolean(flags.canPaste) }]
        : [])
    ]);
    groups.push([{ role: "selectAll", enabled: flags.canSelectAll !== false }]);
  } else if (selection) {
    groups.push([{ role: "copy" }]);
  }

  if (selection) {
    groups.push([
      ...(webLink ? [] : [{ role: "shareMenu" as const, sharingItem: { texts: [selection] } }]),
      { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] }
    ]);
  }

  return groups.flatMap((group, index) =>
    index === 0 ? group : [{ type: "separator" as const }, ...group]
  );
}

export function createContextMenus({
  Menu: MenuClass,
  clipboard,
  openLink,
  browserAvailable
}: {
  Menu: Pick<typeof Menu, "buildFromTemplate">;
  clipboard: Pick<Clipboard, "writeText">;
  openLink: (url: string, behavior?: LinkOpenBehavior) => Promise<unknown>;
  browserAvailable: () => boolean;
}): ContextMenuHost {
  const described = new WeakMap<WebContents, unknown>();

  function install(webContents: WebContents): void {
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
          saveImage: (url) => webContents.downloadURL(url),
          lookUp: () => webContents.showDefinitionForSelection(),
          replaceMisspelling: (word) => webContents.replaceMisspelling(word),
          learnSpelling: (word) => webContents.session.addWordToSpellCheckerDictionary(word),
          command: (command) => webContents.send(ipcContract.contextMenu.onCommand.channel, command)
        },
        { items, browserAvailable: browserAvailable() }
      );
      if (template.length === 0) return;
      MenuClass.buildFromTemplate(template).popup();
    });
  }

  function registerIpc(
    ipcMain: IpcMain,
    trust: TrustPolicies<typeof ipcContract.contextMenu>
  ): void {
    defineHandlers(
      ipcMain,
      ipcContract.contextMenu,
      {
        describe: (event, items) => {
          described.set(event.sender, items);
        }
      },
      trust
    );
  }

  return { install, registerIpc };
}
