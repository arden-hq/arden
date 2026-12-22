export const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export const pngSize = (bytes: Uint8Array): { width: number; height: number } | undefined => {
  if (bytes.length < 24 || !PNG_SIGNATURE.equals(bytes.subarray(0, 8))) return undefined
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.toString("latin1", 12, 16) !== "IHDR") return undefined
  return { width: view.readUInt32BE(16), height: view.readUInt32BE(20) }
}
