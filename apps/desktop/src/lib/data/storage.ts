import { decodeJsonText } from "@/lib/data/jsonText";

type ReadArea = Pick<Storage, "getItem">;
type WriteArea = Pick<Storage, "setItem">;
type RemoveArea = Pick<Storage, "removeItem">;

export function readStored<T>(
  key: string,
  decode: (value: unknown) => T | undefined,
  storage?: ReadArea
): T | undefined {
  try {
    const raw = (storage ?? localStorage).getItem(key);
    return raw === null ? undefined : decode(decodeJsonText(raw));
  } catch {
    return undefined;
  }
}

export function isStoredAbsent(key: string, storage?: ReadArea): boolean {
  try {
    return (storage ?? localStorage).getItem(key) === null;
  } catch {
    return false;
  }
}

export function writeStored(key: string, value: unknown, storage?: WriteArea): boolean {
  try {
    (storage ?? localStorage).setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function readStoredText(key: string, storage?: ReadArea): string | undefined {
  try {
    return (storage ?? localStorage).getItem(key) ?? undefined;
  } catch {
    return undefined;
  }
}

export function writeStoredText(key: string, text: string, storage?: WriteArea): boolean {
  try {
    (storage ?? localStorage).setItem(key, text);
    return true;
  } catch {
    return false;
  }
}

export function removeStored(key: string, storage?: RemoveArea): boolean {
  try {
    (storage ?? localStorage).removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export const sessionArea: ReadArea & WriteArea & RemoveArea = {
  getItem: (key) => sessionStorage.getItem(key),
  setItem: (key, value) => sessionStorage.setItem(key, value),
  removeItem: (key) => sessionStorage.removeItem(key)
};
