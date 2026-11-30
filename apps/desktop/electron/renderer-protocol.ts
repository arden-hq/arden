import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Net, Protocol, WebContentsView } from "electron";
import { resolveDesktopRoot } from "./desktop-root.ts";
import { isWithin } from "./vendor/std.cjs";

const RENDERER_SCHEME = "arden-app";
const RENDERER_HOST = "renderer";
export const RENDERER_ORIGIN = `${RENDERER_SCHEME}://${RENDERER_HOST}`;
const RENDERER_ROOT = path.join(resolveDesktopRoot(__dirname), "dist/renderer");

export function registerRendererScheme(
  protocol: Pick<Protocol, "registerSchemesAsPrivileged">
): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: RENDERER_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true }
    }
  ]);
}

export function rendererUrl(file: string): string {
  return `${RENDERER_SCHEME}://${RENDERER_HOST}/${file}`;
}

export function rendererPathOf(url: string): string | undefined {
  let parsed: URL;
  let decodedPath: string;
  try {
    parsed = new URL(url);
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== `${RENDERER_SCHEME}:` || parsed.host !== RENDERER_HOST) return undefined;
  const target = path.resolve(RENDERER_ROOT, `.${decodedPath}`);
  if (target === RENDERER_ROOT || !isWithin(RENDERER_ROOT, target)) return undefined;
  return path.relative(RENDERER_ROOT, target);
}

export function handleRendererScheme({
  protocol,
  net
}: {
  protocol: Pick<Protocol, "handle">;
  net: Pick<Net, "fetch">;
}): void {
  protocol.handle(RENDERER_SCHEME, (request) => {
    const relative = rendererPathOf(request.url);
    if (relative === undefined) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(path.join(RENDERER_ROOT, relative)).href);
  });
}

export async function migrateRendererStorage({
  WebContentsView: View,
  userDataPath
}: {
  WebContentsView: typeof WebContentsView;
  userDataPath: string;
}): Promise<void> {
  const markerPath = path.join(userDataPath, "renderer-origin-migrated");
  if (existsSync(markerPath)) return;
  const hostFile = "visualization-frame.html";
  const { webContents } = new View({
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  try {
    await webContents.loadURL(pathToFileURL(path.join(RENDERER_ROOT, hostFile)).href);
    const entries: unknown = await webContents.executeJavaScript("Object.entries(localStorage)");
    if (Array.isArray(entries) && entries.length > 0) {
      await webContents.loadURL(rendererUrl(hostFile));
      await webContents.executeJavaScript(`for (const [key, value] of ${JSON.stringify(entries)}) {
        if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      }`);
    }
    await fs.writeFile(markerPath, "");
  } finally {
    webContents.close();
  }
}
