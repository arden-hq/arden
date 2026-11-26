export const URL_PROTOCOL = Object.freeze({ http: "http:", https: "https:", file: "file:" });

export function isWebProtocol(protocol: string): boolean {
  return protocol === URL_PROTOCOL.https || protocol === URL_PROTOCOL.http;
}
