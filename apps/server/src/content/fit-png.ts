import { fitDimensions, type ImageSize } from "../lib/prompt-image.js"
import type { FittedImage, PngRequest } from "./jobs.js"
import { decodePng, encodePng, type RgbaImage } from "./png.js"

export const fitPng = (options: PngRequest): FittedImage | undefined => {
  const decoded = decodePng(options.bytes)
  if (decoded === undefined) return undefined
  const source = { width: decoded.width, height: decoded.height }
  const size = fitDimensions(
    decoded,
    { maxSide: options.limits.fitSide, maxPatches: options.limits.fitPatches },
    options.limits.patchSize
  )
  if (size.width === source.width && size.height === source.height) {
    return { mediaType: "image/png", data: options.bytes, source, size }
  }
  return { mediaType: "image/png", data: encodePng(resample(decoded, size)), source, size }
}

const resample = (image: RgbaImage, size: ImageSize): RgbaImage => {
  const wide = resampleAxis({
    pixels: image.pixels,
    lines: image.height,
    from: image.width,
    to: size.width,
    stride: 1,
    lineStride: image.width,
    outStride: 1,
    outLineStride: size.width
  })
  const pixels = resampleAxis({
    pixels: wide,
    lines: size.width,
    from: image.height,
    to: size.height,
    stride: size.width,
    lineStride: 1,
    outStride: size.width,
    outLineStride: 1
  })
  return { width: size.width, height: size.height, pixels }
}

const resampleAxis = (input: {
  readonly pixels: Uint8Array
  readonly lines: number
  readonly from: number
  readonly to: number
  readonly stride: number
  readonly lineStride: number
  readonly outStride: number
  readonly outLineStride: number
}): Uint8Array => {
  const out = new Uint8Array(input.lines * input.to * 4)
  const ratio = input.from / input.to
  const support = Math.max(1, ratio)
  const taps = Array.from({ length: input.to }, (_, index) => {
    const center = (index + 0.5) * ratio
    const first = Math.max(0, Math.floor(center - support))
    const last = Math.min(input.from - 1, Math.ceil(center + support))
    const weights: Array<number> = []
    for (let s = first; s <= last; s += 1) {
      weights.push(Math.max(0, 1 - Math.abs(s + 0.5 - center) / support))
    }
    const total = weights.reduce((sum, weight) => sum + weight, 0)
    return { first, weights: weights.map((weight) => weight / total) }
  })
  for (let line = 0; line < input.lines; line += 1) {
    for (let index = 0; index < input.to; index += 1) {
      const tap = taps[index]
      if (tap === undefined) continue
      let red = 0
      let green = 0
      let blue = 0
      let alpha = 0
      for (let k = 0; k < tap.weights.length; k += 1) {
        const weight = tap.weights[k] ?? 0
        const at = (line * input.lineStride + (tap.first + k) * input.stride) * 4
        red += (input.pixels[at] ?? 0) * weight
        green += (input.pixels[at + 1] ?? 0) * weight
        blue += (input.pixels[at + 2] ?? 0) * weight
        alpha += (input.pixels[at + 3] ?? 0) * weight
      }
      const target = (line * input.outLineStride + index * input.outStride) * 4
      out[target] = Math.round(red)
      out[target + 1] = Math.round(green)
      out[target + 2] = Math.round(blue)
      out[target + 3] = Math.round(alpha)
    }
  }
  return out
}
