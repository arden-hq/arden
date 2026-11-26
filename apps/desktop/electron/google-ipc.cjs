const { importGoogleOAuthClient } = require("./google-oauth-client.cjs");
const { ipcContract: ipc, defineHandlers } = require("./ipc-contract.cjs");
const { HTTP_METHOD } = require("./http-values.cjs");

/**
 * @param {{
 *   ipcMain: import("electron").IpcMain,
 *   trust: import("./ipc-contract-types.cjs").TrustPolicies<typeof ipc.google>,
 *   BrowserWindow: typeof import("electron").BrowserWindow,
 *   dialog: import("electron").Dialog,
 *   request: (input: { path: string, method: string, body?: string }) => Promise<{ ok: boolean, data: unknown }>,
 * }} options
 */
function registerGoogleIpc({ ipcMain, trust, BrowserWindow, dialog, request }) {
  defineHandlers(
    ipcMain,
    ipc.google,
    {
      importClient: async (event) => {
        const { GOOGLE_CLIENT_SECRET, googleDecoders, googleRoutes } =
          await import("@arden-hq/protocol/google");
        return importGoogleOAuthClient({
          chooseFile: async () => {
            const owner = BrowserWindow.fromWebContents(event.sender);
            /** @type {import("electron").OpenDialogOptions} */
            const options = {
              title: "Import Google client",
              properties: ["openFile"],
              filters: [{ name: "Google Desktop app client", extensions: ["json"] }]
            };
            const choice = owner
              ? await dialog.showOpenDialog(owner, options)
              : await dialog.showOpenDialog(options);
            return choice.canceled ? undefined : choice.filePaths[0];
          },
          decodeClient: googleDecoders.clientFile,
          configure: async ({ clientId, clientSecret }) => {
            /** @type {import("@arden-hq/protocol/google").GoogleOAuthClient} */
            const client = {
              clientId,
              secret: { kind: GOOGLE_CLIENT_SECRET.confidential, clientSecret }
            };
            const response = await request({
              path: googleRoutes.client,
              method: HTTP_METHOD.post,
              body: JSON.stringify(client)
            });
            if (!response.ok) throw new Error("Google client could not be saved");
            return googleDecoders.configured(response.data);
          }
        });
      }
    },
    trust
  );
}

module.exports = { registerGoogleIpc };
