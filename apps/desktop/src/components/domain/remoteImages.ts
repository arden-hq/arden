import { useSyncExternalStore } from "react";
import { useStore } from "@/stores";

const shown = new Set<string>();
const listeners = new Set<() => void>();
let shownVersion = 0;

function subscribeShown(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function showRemoteImages(srcs: readonly string[]): void {
  for (const src of srcs) shown.add(src);
  shownVersion += 1;
  for (const listener of listeners) listener();
}

const LOGLESS_IMAGE_HOSTS: ReadonlySet<string> = new Set([
  "upload.wikimedia.org",
  "encrypted-tbn0.gstatic.com",
  "encrypted-tbn1.gstatic.com",
  "encrypted-tbn2.gstatic.com",
  "encrypted-tbn3.gstatic.com"
]);

export function remoteImageHost(src: string): string | undefined {
  if (!/^https:/i.test(src) || !URL.canParse(src)) return undefined;
  return new URL(src).hostname || undefined;
}

export interface RemoteImageSource {
  readonly src: string;
  readonly host: string;
}

export function useWaitingRemoteImages(
  images: readonly RemoteImageSource[]
): readonly RemoteImageSource[] {
  const trusted = useStore((state) => state.prefs.imageSites);
  useSyncExternalStore(subscribeShown, () => shownVersion);
  return images.filter(
    (image) =>
      !shown.has(image.src) &&
      !LOGLESS_IMAGE_HOSTS.has(image.host) &&
      !trusted.some((site) => site.host === image.host)
  );
}
