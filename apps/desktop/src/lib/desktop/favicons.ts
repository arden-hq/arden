import { getDomain } from "tldts";
import { faviconsBridge } from "@/lib/desktop/bridge";
import { isWebProtocol, URL_PROTOCOL } from "@/lib/dom/urlProtocol";

const resolved = new Map<string, string | null>();
const inFlight = new Map<string, Promise<string | null>>();
const listeners = new Set<() => void>();

export function faviconHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol, hostname } = new URL(url);
    if (!isWebProtocol(protocol)) return null;
    return hostname.replace(/^www\./, "").toLowerCase() || null;
  } catch {
    return null;
  }
}

export function linkFaviconDomain(href: string | undefined): string | null {
  if (!href) return null;
  try {
    const { protocol, hostname } = new URL(href);
    return protocol === URL_PROTOCOL.https ? getDomain(hostname) : null;
  } catch {
    return null;
  }
}

function announce() {
  for (const listener of listeners) listener();
}

export function faviconFromCache(host: string): string | null | undefined {
  return resolved.get(host);
}

export function requestFavicon(host: string): void {
  if (resolved.has(host) || inFlight.has(host)) return;
  const favicons = faviconsBridge();
  if (!favicons) {
    resolved.set(host, null);
    return;
  }
  const run = favicons
    .get(host)
    .then(visibleIcon)
    .catch(() => null)
    .then((icon) => {
      resolved.set(host, icon);
      inFlight.delete(host);
      announce();
      return icon;
    });
  inFlight.set(host, run);
}

export function dropFavicon(host: string): void {
  if (resolved.get(host) === null) return;
  resolved.set(host, null);
  announce();
}

const MIN_INK = 0.03;

async function visibleIcon(icon: string | null): Promise<string | null> {
  if (icon === null || typeof document === "undefined") return icon;
  const side = 16;
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return icon;
  const image = new Image();
  image.src = icon;
  await image.decode();
  context.fillStyle = "white";
  context.fillRect(0, 0, side, side);
  context.drawImage(image, 0, 0, side, side);
  const { data } = context.getImageData(0, 0, side, side);
  let ink = 0;
  for (let at = 0; at < data.length; at += 4) {
    const lightest = Math.min(data[at] ?? 255, data[at + 1] ?? 255, data[at + 2] ?? 255);
    if (lightest < 224) ink += 1;
  }
  return ink / (side * side) < MIN_INK ? null : icon;
}

export function subscribeToFavicons(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
