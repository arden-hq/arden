import { CAUSTIC_FRAGMENT } from "./causticShader";
import type { MarkFrame } from "./causticFrames";

const CACHE_VERSION = 1;
const DATABASE = "space-mark-frames";
const STORE = "frames";
const MAX_ENTRIES = 300;

const shaderHash = hashOf(CAUSTIC_FRAGMENT);

export function frameKey({ id: _id, first: _first, ...numbers }: MarkFrame): string {
  return `${CACHE_VERSION}|${shaderHash}|${JSON.stringify(numbers)}`;
}

let opened: Promise<IDBDatabase | undefined> | undefined;
const loaded = new Map<string, Blob>();
let load: Promise<void> | undefined;
let ready = false;

export function loadFrames(): Promise<void> {
  load ??= database()
    .then((db) => {
      if (!db) return undefined;
      return new Promise<void>((resolve) => {
        const request = db.transaction(STORE).objectStore(STORE).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return resolve();
          if (typeof cursor.key === "string" && cursor.value instanceof Blob)
            loaded.set(cursor.key, cursor.value);
          cursor.continue();
        };
        request.onerror = () => resolve();
      });
    })
    .then(() => {
      ready = true;
    });
  return load;
}

export function findFrame(key: string): Blob | undefined {
  return ready ? loaded.get(key) : undefined;
}

export async function keepFrame(key: string, canvas: OffscreenCanvas): Promise<void> {
  const [db, blob] = await Promise.all([
    database(),
    canvas.convertToBlob({ type: "image/png" }).catch(() => undefined)
  ]);
  if (!db || !blob) return;
  if (loaded.size >= MAX_ENTRIES) {
    loaded.clear();
    db.transaction(STORE, "readwrite").objectStore(STORE).clear();
  }
  loaded.set(key, blob);
  db.transaction(STORE, "readwrite").objectStore(STORE).put(blob, key);
}

function database(): Promise<IDBDatabase | undefined> {
  opened ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(undefined);
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(undefined);
    request.onblocked = () => resolve(undefined);
  });
  return opened;
}

function hashOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}
