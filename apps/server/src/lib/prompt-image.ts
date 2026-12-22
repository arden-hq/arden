import type { ImageInputLimits } from "@arden-hq/loop"
import { IMAGE_MEDIA_TYPE } from "@arden-hq/std/message-vocabulary"

import { pngSize } from "./png-size.js"

export interface ImageSize {
  readonly width: number
  readonly height: number
}

export const OPENAI_IMAGE_INPUT: ImageInputLimits = {
  patchSize: 32,
  fitSide: 2048,
  fitPatches: 2500,
  maxPatches: 30_000
}

export const patchCount = (size: ImageSize, patchSize: number): number =>
  Math.ceil(size.width / patchSize) * Math.ceil(size.height / patchSize)

export const fitsLimits = (
  size: ImageSize,
  limits: { readonly maxSide: number; readonly maxPatches: number },
  patchSize: number
): boolean =>
  size.width <= limits.maxSide &&
  size.height <= limits.maxSide &&
  patchCount(size, patchSize) <= limits.maxPatches

export const fitDimensions = (
  size: ImageSize,
  limits: { readonly maxSide: number; readonly maxPatches: number },
  patchSize: number
): ImageSize => {
  const source = { width: Math.max(1, size.width), height: Math.max(1, size.height) }
  if (fitsLimits(source, limits, patchSize)) return source
  const sideScale = Math.min(1, limits.maxSide / Math.max(source.width, source.height))
  const capped = {
    width: Math.max(1, Math.round(source.width * sideScale)),
    height: Math.max(1, Math.round(source.height * sideScale))
  }
  if (fitsLimits(capped, limits, patchSize)) return capped
  const areaScale = Math.sqrt(
    (patchSize * patchSize * limits.maxPatches) / capped.width / capped.height
  )
  const wide = (capped.width * areaScale) / patchSize
  const high = (capped.height * areaScale) / patchSize
  const scale = areaScale * Math.min(Math.floor(wide) / wide, Math.floor(high) / high)
  return {
    width: Math.max(1, Math.floor(capped.width * scale)),
    height: Math.max(1, Math.floor(capped.height * scale))
  }
}

export const imageSize = (bytes: Uint8Array, mediaType: string): ImageSize | undefined => {
  if (mediaType === IMAGE_MEDIA_TYPE.png) return pngSize(bytes)
  if (mediaType === IMAGE_MEDIA_TYPE.jpeg) return jpegSize(bytes)
  return undefined
}

const jpegSize = (bytes: Uint8Array): ImageSize | undefined => {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return undefined
    const marker = bytes[offset + 1] ?? 0
    if (marker === 0xff) {
      offset += 1
      continue
    }
    const length = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0)
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        height: ((bytes[offset + 5] ?? 0) << 8) | (bytes[offset + 6] ?? 0),
        width: ((bytes[offset + 7] ?? 0) << 8) | (bytes[offset + 8] ?? 0)
      }
    }
    offset += 2 + length
  }
  return undefined
}
