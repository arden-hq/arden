const { showMessageBox } = require("./message-box.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { importMcpOAuthClient } = require("./mcp-oauth-client.cjs");

const SIGN_IN_APP_TITLE = Object.freeze({ slack: "Slack", github: "GitHub" });
/** @typedef {keyof typeof SIGN_IN_APP_TITLE} SignInApp */

/** @param {unknown} value @returns {value is SignInApp} */
function isSignInApp(value) {
  return typeof value === "string" && Object.hasOwn(SIGN_IN_APP_TITLE, value);
}

/**
 * @param {{
 * ipcMain: import("electron").IpcMain,
 * trust: import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.mcp>,
 * BrowserWindow: typeof import("electron").BrowserWindow,
 * dialog: import("electron").Dialog,
 * vault: ReturnType<typeof import("./credential-vault.cjs").createCredentialVault>,
 * apps: Record<"slack" | "github", { reference: { clientIdReference: string, clientSecretReference: string }, bundled: { clientId: string, clientSecret: string } | null }>,
 * request: (input: { path: string, method: string }) => Promise<{ ok: boolean, data: unknown }>
 * }} options
 */
function registerMcpClientIpc({ ipcMain, trust, BrowserWindow, dialog, vault, apps, request }) {
  defineHandlers(
    ipcMain,
    ipc.mcp,
    {
      clientState: async (_event, preset) => {
        const { reference, bundled } = appFor(apps, preset);
        const custom = await vault.resolveClient(reference);
        return { source: custom === null ? bundledSource(bundled) : "custom" };
      },
      importClient: async (event, preset) => {
        const { reference } = appFor(apps, preset);
        const title = isSignInApp(preset) ? SIGN_IN_APP_TITLE[preset] : SIGN_IN_APP_TITLE.slack;
        const { MCP_SERVER_PRESET, mcpDecoders, mcpRoutes } =
          await import("@arden-hq/protocol/mcp");
        const owner = BrowserWindow.fromWebContents(event.sender);
        return importMcpOAuthClient({
          chooseFile: async () => {
            /** @type {import("electron").OpenDialogOptions} */
            const options = {
              title: `Import ${title} app credentials`,
              properties: ["openFile"],
              filters: [{ name: "App credentials", extensions: ["json"] }]
            };
            const choice = owner
              ? await dialog.showOpenDialog(owner, options)
              : await dialog.showOpenDialog(options);
            return choice.canceled ? undefined : choice.filePaths[0];
          },
          retireConnection: async () => {
            const response = await request({ path: mcpRoutes.collection, method: "GET" });
            if (!response.ok) throw new Error("Connections could not be read");
            const servers = mcpDecoders
              .list(response.data)
              .servers.filter(
                (server) =>
                  server.preset.kind === MCP_SERVER_PRESET.preset && server.preset.id === preset
              );
            if (servers.length > 0) {
              /** @type {import("electron").MessageBoxOptions} */
              const options = {
                type: "question",
                buttons: ["Cancel", "Replace app"],
                defaultId: 0,
                cancelId: 0,
                message: `Replace the ${title} app?`,
                detail: `Your current ${title} connection and tool approvals will be cleared. Sign in again after importing.`
              };
              const choice = await showMessageBox(dialog, owner, options);
              if (choice.response !== 1) return false;
            }
            for (const server of servers) {
              const removed = await request({
                path: mcpRoutes.server(server.name),
                method: "DELETE"
              });
              if (!removed.ok) throw new Error(`${title} connection could not be cleared`);
            }
            return true;
          },
          save: (client) => vault.setClient(reference, client)
        });
      }
    },
    trust
  );
}
module.exports = { registerMcpClientIpc };

/** @param {{ clientId: string, clientSecret: string } | null} bundled */
function bundledSource(bundled) {
  return bundled === null ? "missing" : "arden";
}

/** @param {Record<"slack" | "github", { reference: { clientIdReference: string, clientSecretReference: string }, bundled: { clientId: string, clientSecret: string } | null }>} apps @param {unknown} preset */
function appFor(apps, preset) {
  if (!isSignInApp(preset)) throw new TypeError("Unsupported sign-in app");
  return apps[preset];
}
