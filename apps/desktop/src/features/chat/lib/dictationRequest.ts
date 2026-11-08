type Press = () => void;

let host: Press | null = null;

export function registerDictationHost(press: Press): () => void {
  host = press;
  return () => {
    if (host === press) host = null;
  };
}

export function requestDictation(): boolean {
  if (!host) return false;
  host();
  return true;
}
