import { linksBridge } from "@/lib/desktop/bridge";

export async function openAuthorization(authorizationUrl: string): Promise<void> {
  await linksBridge().openExternal(authorizationUrl);
}
